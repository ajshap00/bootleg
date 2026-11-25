// Bootleg desktop app: a window on the Bootleg server, a tray menu, and the server itself
// started and stopped inside WSL (scripts/run-server.sh).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod server;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Url, WebviewWindow, WindowEvent, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_window_state::StateFlags;

use server::{health, is_loopback, Server};

/// Passed by "Open at login": start hidden in the tray.
const MINIMIZED_ARG: &str = "--minimized";
const TICK: Duration = Duration::from_secs(2);

/// Settings saved as config.json in %APPDATA%\app.bootleg.desktop.
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub server_url: String,
    /// Start the server when it is not running (only for a localhost address).
    pub manage_server: bool,
    pub wsl_distro: String,
    pub server_script: String,
    pub tray_notice_shown: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            server_url: "http://localhost:8000".into(),
            manage_server: true,
            wsl_distro: "Ubuntu".into(),
            server_script: "~/bootleg/scripts/run-server.sh".into(),
            tray_notice_shown: false,
        }
    }
}

impl Config {
    fn load(path: &Path) -> Self {
        fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn save(&self, path: &Path) {
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        if let Ok(json) = serde_json::to_string_pretty(self) {
            let _ = fs::write(path, json);
        }
    }

    pub fn manages_server(&self) -> bool {
        self.manage_server && is_loopback(&self.server_url)
    }
}

/// What the web app's `window.bootlegDesktop.state()` returns.
#[derive(Clone, Default, Deserialize)]
struct PlayerState {
    title: Option<String>,
    artist: Option<String>,
    playing: bool,
}

struct TrayItems {
    icon: TrayIcon<Wry>,
    show_hide: MenuItem<Wry>,
    play_pause: MenuItem<Wry>,
    status: MenuItem<Wry>,
    start: MenuItem<Wry>,
    stop: MenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
}

pub struct Desktop {
    pub config: Mutex<Config>,
    config_path: PathBuf,
    pub server: Mutex<Server>,
    tray: OnceLock<TrayItems>,
    /// The bundled launcher page, to come back to from "Change server address…".
    launcher_url: OnceLock<Url>,
    player: Mutex<Option<PlayerState>>,
    tooltip: Mutex<String>,
}

fn desktop(app: &AppHandle) -> tauri::State<'_, Desktop> {
    app.state::<Desktop>()
}

fn config(app: &AppHandle) -> Config {
    desktop(app).config.lock().unwrap().clone()
}

pub fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

// ---- window -------------------------------------------------------------------------------

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn show_window(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    sync_show_hide(app);
}

fn toggle_window(app: &AppHandle) {
    let Some(w) = main_window(app) else { return };
    if w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) {
        let _ = w.hide();
        sync_show_hide(app);
    } else {
        show_window(app);
    }
}

fn sync_show_hide(app: &AppHandle) {
    let visible = main_window(app).is_some_and(|w| w.is_visible().unwrap_or(false));
    if let Some(t) = desktop(app).tray.get() {
        let _ = t
            .show_hide
            .set_text(if visible { "Hide Bootleg" } else { "Show Bootleg" });
    }
}

/// True while the window shows the server's page rather than the bundled launcher.
fn on_server_page(app: &AppHandle, w: &WebviewWindow) -> bool {
    let (Ok(url), Some(launcher)) = (w.url(), desktop(app).launcher_url.get().cloned()) else {
        return false;
    };
    url.scheme() != launcher.scheme() || url.host_str() != launcher.host_str()
}

fn open_launcher_setup(app: &AppHandle) {
    let (Some(w), Some(mut url)) = (main_window(app), desktop(app).launcher_url.get().cloned()) else {
        return;
    };
    url.set_query(Some("setup"));
    let _ = w.navigate(url);
    show_window(app);
}

// ---- player ------------------------------------------------------------------------------

/// Runs `window.bootlegDesktop.<action>()` in the web app (frontend/src/player/desktopBridge.ts).
fn player(app: &AppHandle, action: &str) {
    if let Some(w) = main_window(app) {
        let _ = w.eval(format!("window.bootlegDesktop && window.bootlegDesktop.{action}()"));
    }
}

fn poll_player(app: &AppHandle) {
    let Some(w) = main_window(app) else { return };
    if !on_server_page(app, &w) {
        *desktop(app).player.lock().unwrap() = None;
        return;
    }
    let handle = app.clone();
    let _ = w.eval_with_callback(
        "window.bootlegDesktop ? window.bootlegDesktop.state() : null",
        move |json| {
            *desktop(&handle).player.lock().unwrap() = parse_player_state(&json);
        },
    );
}

/// The eval result arrives as JSON; some webviews wrap it in a JSON string once more.
fn parse_player_state(json: &str) -> Option<PlayerState> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    let value = match value {
        serde_json::Value::String(inner) => serde_json::from_str(&inner).ok()?,
        other => other,
    };
    serde_json::from_value(value).ok()
}

// ---- tray --------------------------------------------------------------------------------

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str, enabled: bool| MenuItem::with_id(app, id, text, enabled, None::<&str>);
    let show_hide = item("show_hide", "Hide Bootleg", true)?;
    let play_pause = item("play_pause", "Play/Pause", true)?;
    let next = item("next", "Next", true)?;
    let prev = item("prev", "Previous", true)?;
    let status = item("status", "Server: checking…", false)?;
    let start = item("start", "Start server", false)?;
    let stop = item("stop", "Stop server", false)?;
    let change = item("change_server", "Change server address…", true)?;
    let login = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart = CheckMenuItem::with_id(app, "autostart", "Open at login", true, login, None::<&str>)?;
    let quit = item("quit", "Quit Bootleg", true)?;
    let menu = Menu::with_items(
        app,
        &[
            &show_hide,
            &PredefinedMenuItem::separator(app)?,
            &play_pause,
            &next,
            &prev,
            &PredefinedMenuItem::separator(app)?,
            &status,
            &start,
            &stop,
            &change,
            &PredefinedMenuItem::separator(app)?,
            &autostart,
            &quit,
        ],
    )?;
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("Bootleg")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id().0.as_str()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let icon = builder.build(app)?;
    let _ = desktop(app).tray.set(TrayItems {
        icon,
        show_hide,
        play_pause,
        status,
        start,
        stop,
        autostart,
    });
    Ok(())
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "show_hide" => toggle_window(app),
        "play_pause" => player(app, "toggle"),
        "next" => player(app, "next"),
        "prev" => player(app, "prev"),
        "start" => {
            if let Err(e) = server::start(app) {
                notify(app, "Could not start the Bootleg server", &e);
            }
            refresh_soon(app);
        }
        "stop" => {
            let app = app.clone();
            std::thread::spawn(move || {
                server::stop(&app);
                server::tick(&app);
            });
        }
        "change_server" => open_launcher_setup(app),
        "autostart" => toggle_autostart(app),
        "quit" => quit(app),
        _ => {}
    }
}

fn refresh_soon(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || server::tick(&app));
}

fn toggle_autostart(app: &AppHandle) {
    let launcher = app.autolaunch();
    let _ = if launcher.is_enabled().unwrap_or(false) {
        launcher.disable()
    } else {
        launcher.enable()
    };
    if let Some(t) = desktop(app).tray.get() {
        let _ = t.autostart.set_checked(launcher.is_enabled().unwrap_or(false));
    }
}

/// Server status, enabled items and tooltip. Called from the monitor after every health check.
pub fn update_tray(app: &AppHandle, cfg: &Config, healthy: bool, starting: bool) {
    let d = desktop(app);
    let Some(t) = d.tray.get() else { return };
    let local = is_loopback(&cfg.server_url);
    let status = match (local, healthy, starting) {
        (false, true, _) => "Server: running (other PC)",
        (false, false, _) => "Server: not reachable (other PC)",
        (true, true, _) => "Server: running",
        (true, false, true) => "Server: starting…",
        (true, false, false) => "Server: stopped",
    };
    let _ = t.status.set_text(status);
    let _ = t.start.set_enabled(local && !healthy && !starting);
    let _ = t.stop.set_enabled(local && (healthy || starting));

    let player = d.player.lock().unwrap().clone().unwrap_or_default();
    let _ = t.play_pause.set_text(if player.playing { "Pause" } else { "Play" });

    let mut tooltip = String::from("Bootleg");
    if !healthy {
        tooltip.push_str(if starting {
            " (server starting)"
        } else {
            " (server stopped)"
        });
    } else if let Some(title) = &player.title {
        tooltip.push_str(&format!("\n{title}"));
        if let Some(artist) = player.artist.as_deref().filter(|a| !a.is_empty()) {
            tooltip.push_str(&format!(" – {artist}"));
        }
    }
    // Windows cuts tray tooltips at 127 characters.
    let tooltip: String = tooltip.chars().take(120).collect();
    let mut last = d.tooltip.lock().unwrap();
    if *last != tooltip {
        let _ = t.icon.set_tooltip(Some(&tooltip));
        *last = tooltip;
    }
    drop(last);
    sync_show_hide(app);
    poll_player(app);
}

fn quit(app: &AppHandle) {
    if !desktop(app).server.lock().unwrap().started_by_us() {
        app.exit(0);
        return;
    }
    let handle = app.clone();
    app.dialog()
        .message(
            "Bootleg started the music server when it opened.\n\n\
             Stop the server too?\n\n\
             Yes: stop it.\nNo: keep it running for your phone and other devices.",
        )
        .title("Quit Bootleg")
        .buttons(MessageDialogButtons::YesNoCancel)
        .show_with_result(move |answer| match answer {
            MessageDialogResult::Yes => {
                std::thread::spawn(move || {
                    server::stop(&handle);
                    handle.exit(0);
                });
            }
            MessageDialogResult::No => handle.exit(0),
            _ => {}
        });
}

// ---- commands for the launcher page ------------------------------------------------------
// Only the bundled page can call these: Tauri refuses custom commands from remote pages unless
// a capability allows that, and none does.

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LauncherInfo {
    url: String,
    managed: bool,
    starting: bool,
}

/// The saved address. Starts the server when the app manages it and it does not answer.
#[tauri::command]
async fn launcher_init(app: AppHandle, window: WebviewWindow) -> Result<LauncherInfo, String> {
    // The launcher calls this, so its address is the way back for "Change server address…".
    if let Ok(url) = window.url() {
        let _ = desktop(&app).launcher_url.set(url);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = config(&app);
        let managed = cfg.manages_server();
        let starting = managed && !health(&cfg.server_url) && server::start(&app).is_ok();
        LauncherInfo {
            url: cfg.server_url,
            managed,
            starting,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn launcher_info(app: AppHandle) -> LauncherInfo {
    let cfg = config(&app);
    let starting = desktop(&app).server.lock().unwrap().starting();
    LauncherInfo {
        managed: cfg.manages_server(),
        url: cfg.server_url,
        starting,
    }
}

#[tauri::command]
async fn check_health(url: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || health(&url))
        .await
        .unwrap_or(false)
}

#[tauri::command]
fn set_server_url(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("Use an http:// or https:// address.".into());
    }
    let d = desktop(&app);
    let mut cfg = d.config.lock().unwrap();
    cfg.server_url = url.trim_end_matches('/').to_string();
    cfg.save(&d.config_path);
    Ok(())
}

// ---- app ---------------------------------------------------------------------------------

fn main() {
    tauri::Builder::default()
        // Must be first: a second launch only focuses the running app.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::all().difference(StateFlags::VISIBLE))
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![MINIMIZED_ARG]),
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            launcher_init,
            launcher_info,
            check_health,
            set_server_url
        ])
        .on_window_event(|window, event| {
            // Closing hides to the tray; music keeps playing. Quit is in the tray menu.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                let app = window.app_handle();
                sync_show_hide(app);
                let d = desktop(app);
                let mut cfg = d.config.lock().unwrap();
                if !cfg.tray_notice_shown {
                    cfg.tray_notice_shown = true;
                    cfg.save(&d.config_path);
                    notify(
                        app,
                        "Bootleg is still running in the tray",
                        "Music keeps playing. Right-click the tray icon to quit.",
                    );
                }
            }
        })
        .setup(|app| {
            let config_path = app.path().app_config_dir()?.join("config.json");
            let config = Config::load(&config_path);
            app.manage(Desktop {
                config: Mutex::new(config),
                config_path,
                server: Mutex::new(Server::default()),
                tray: OnceLock::new(),
                launcher_url: OnceLock::new(),
                player: Mutex::new(None),
                tooltip: Mutex::new(String::new()),
            });
            let handle = app.handle().clone();
            build_tray(&handle)?;
            if !std::env::args().any(|a| a == MINIMIZED_ARG) {
                show_window(&handle);
            }
            std::thread::spawn(move || server::monitor(handle, TICK));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Bootleg");
}
