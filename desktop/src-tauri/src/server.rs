// The Bootleg server inside WSL: health checks, start, graceful stop, and a monitor that
// restarts a server this app started when it dies (at most 3 starts in 5 minutes).
use std::collections::VecDeque;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Url};

use crate::{notify, update_tray, Config, Desktop};

const RESTART_LIMIT: usize = 3;
const RESTART_WINDOW: Duration = Duration::from_secs(300);
const LOG_HINT: &str = "Log: ~/bootleg-logs/server.log in Ubuntu.";

#[derive(Default)]
pub struct Server {
    /// The `wsl.exe … run-server.sh` process this app started. The script execs uvicorn, so it
    /// lives exactly as long as the server, or exits at once when a server was already running.
    child: Option<Child>,
    /// Set while the tray's Stop server (or Quit) is stopping it, so that is not a crash.
    stopping: bool,
    healthy: bool,
    /// Every start attempt, for the restart limit.
    starts: VecDeque<Instant>,
}

impl Server {
    /// This app started the server and it is running (or still starting).
    pub fn started_by_us(&mut self) -> bool {
        self.reap();
        self.child.is_some()
    }

    pub fn starting(&self) -> bool {
        self.child.is_some() && !self.healthy
    }

    /// Clears `child` when the process has exited; returns true if it had.
    fn reap(&mut self) -> bool {
        let exited = match self.child.as_mut().map(Child::try_wait) {
            Some(Ok(Some(_)) | Err(_)) => true,
            Some(Ok(None)) | None => false,
        };
        if exited {
            self.child = None;
        }
        exited
    }

    fn recent_starts(&mut self) -> usize {
        let now = Instant::now();
        self.starts.retain(|t| now.duration_since(*t) < RESTART_WINDOW);
        self.starts.len()
    }
}

/// GET <url>/api/health answers {"ok": true}.
pub fn health(url: &str) -> bool {
    static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
    let agent = AGENT.get_or_init(|| {
        let mut builder = ureq::AgentBuilder::new().timeout(Duration::from_secs(3));
        if let Ok(tls) = native_tls::TlsConnector::new() {
            builder = builder.tls_connector(Arc::new(tls));
        }
        builder.build()
    });
    let url = format!("{}/api/health", url.trim_end_matches('/'));
    agent
        .get(&url)
        .call()
        .ok()
        .and_then(|res| res.into_string().ok())
        .and_then(|body| serde_json::from_str::<serde_json::Value>(&body).ok())
        .is_some_and(|v| v.get("ok") == Some(&serde_json::Value::Bool(true)))
}

/// Only a server on this PC is started and stopped by the app.
pub fn is_loopback(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| matches!(h, "localhost" | "127.0.0.1" | "[::1]")))
        .unwrap_or(false)
}

/// `wsl.exe -d <distro> -- bash -lc "<script> [action]"` without a console window.
fn wsl(cfg: &Config, action: Option<&str>) -> Command {
    let script = match action {
        Some(a) => format!("{} {a}", cfg.server_script),
        None => cfg.server_script.clone(),
    };
    let mut cmd = Command::new("wsl.exe");
    cmd.args(["-d", &cfg.wsl_distro, "--", "bash", "-lc", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Starts the server in WSL unless this app already has it running.
pub fn start(app: &AppHandle) -> Result<(), String> {
    let d = app.state::<Desktop>();
    let cfg = d.config.lock().unwrap().clone();
    let mut s = d.server.lock().unwrap();
    s.reap();
    if s.child.is_some() {
        return Ok(());
    }
    s.starts.push_back(Instant::now());
    let child = wsl(&cfg, None)
        .spawn()
        .map_err(|e| format!("Could not run wsl.exe ({e}). Is WSL installed?"))?;
    s.child = Some(child);
    s.stopping = false;
    Ok(())
}

/// Graceful stop (SIGTERM through the script). Blocks for up to ~15 seconds: call off the UI thread.
pub fn stop(app: &AppHandle) {
    let d = app.state::<Desktop>();
    let cfg = d.config.lock().unwrap().clone();
    let child = {
        let mut s = d.server.lock().unwrap();
        s.stopping = true;
        s.child.take()
    };
    let _ = wsl(&cfg, Some("stop")).status();
    if let Some(mut child) = child {
        for _ in 0..20 {
            if !matches!(child.try_wait(), Ok(None)) {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    d.server.lock().unwrap().stopping = false;
}

/// One health check: notices a crash of our server, restarts it within the limit, updates the tray.
pub fn tick(app: &AppHandle) {
    let d = app.state::<Desktop>();
    let cfg = d.config.lock().unwrap().clone();
    let healthy = health(&cfg.server_url);
    let (died, starting, recent) = {
        let mut s = d.server.lock().unwrap();
        let died = s.reap() && !s.stopping && !healthy;
        s.healthy = healthy;
        (died, s.starting(), s.recent_starts())
    };
    if died && cfg.manages_server() {
        if recent < RESTART_LIMIT {
            notify(app, "Bootleg server stopped", "Restarting it now.");
            if let Err(e) = start(app) {
                notify(app, "Could not restart the Bootleg server", &e);
            }
        } else {
            notify(
                app,
                "Bootleg server keeps stopping",
                &format!("It stopped 3 times in 5 minutes, so it was not restarted. Use Start server in the tray menu. {LOG_HINT}"),
            );
        }
    }
    let starting = starting || d.server.lock().unwrap().starting();
    update_tray(app, &cfg, healthy, starting);
}

/// Runs for the life of the app. At launch it starts the server when the app manages it,
/// so "Open at login" brings the server up even while the window stays hidden.
pub fn monitor(app: AppHandle, every: Duration) {
    let cfg = app.state::<Desktop>().config.lock().unwrap().clone();
    if cfg.manages_server() && !health(&cfg.server_url) {
        if let Err(e) = start(&app) {
            notify(&app, "Could not start the Bootleg server", &e);
        }
    }
    loop {
        tick(&app);
        std::thread::sleep(every);
    }
}
