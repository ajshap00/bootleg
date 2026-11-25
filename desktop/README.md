# Bootleg for Windows

Bootleg for Windows is a desktop app for your Bootleg server. It opens Bootleg in its own window and puts an icon in the system tray. It also starts the server inside WSL (Ubuntu) for you, so you no longer need to open a terminal.

## Install

1. Open the [desktop-latest release](https://github.com/ajshap00/bootleg/releases/tag/desktop-latest) on GitHub.
2. Download **Bootleg-Setup.exe**.
3. Run the file. Windows may show a blue box that says "Windows protected your PC". This happens because the app is not signed with a paid certificate. Click **More info**, then click **Run anyway**.
4. Follow the installer. It installs for your Windows user only and does not ask for an administrator password.

A new installer is built automatically after each change to `desktop/` on `master`. You can also start a build by hand: on GitHub, go to **Actions**, choose **Desktop app**, then click **Run workflow**. To update the app, download the new installer and run it over the old one.

## First launch

On first launch the app checks `http://localhost:8000`, the server running in WSL on this PC.

- If the server is already running, Bootleg opens right away.
- If it is not running, the app shows **Starting server…** and starts it for you. The first start after you turn on the PC can take up to a minute.
- To use a different server (for example another PC on Tailscale), click **Change server** and type its address.

## The tray icon

The Bootleg icon is in the tray, near the clock. Windows sometimes hides it behind the **^** arrow. You can drag it out from there so it is always visible.

- **Left-click** shows or hides the window.
- **Right-click** opens the menu:
  - **Show / Hide Bootleg**
  - **Play / Pause**, **Next**, **Previous**: these control the music.
  - **Server: running / starting / stopped**: shows the server's state.
  - **Start server** / **Stop server**
  - **Change server address…**
  - **Open at login**: tick this to start Bootleg when you sign in to Windows.
  - **Quit Bootleg**

Hover over the icon to see the song that is playing.

Closing the window with **X** does not quit the app. The window hides and the music keeps playing. To quit for real, use **Quit Bootleg** in the tray menu. If the app started the server, it asks whether to stop the server too. Choose **No** to keep the server running for your phone and other devices.

The keyboard's play/pause and next/previous keys, and the Windows media panel, should work as they do in a browser. This has not been tested yet. If they do not work, please report it.

## Open at login

Tick **Open at login** in the tray menu. When you sign in to Windows, Bootleg starts hidden in the tray and starts the server. Untick it to turn this off.

## How the server autostart works

When the app opens and the server does not answer, the app runs this command without opening a console window:

```
wsl.exe -d Ubuntu -- bash -lc "~/bootleg/scripts/run-server.sh"
```

That script starts the live server from `~/bootleg-live` with the same settings as the manual command. It reads secrets and settings from `backend/.env`; nothing private is stored in the app. If a server is already running on port 8000, the script does nothing.

- **Stop server** asks the server to shut down cleanly.
- If a server the app started stops unexpectedly, the app restarts it and shows a notification. If the server stops 3 times within 5 minutes, the app stops restarting it. Use **Start server** after you fix the problem.
- The app starts and stops the server only when the address is `localhost` (this PC).

You can still start the server by hand in Ubuntu with `~/bootleg/scripts/run-server.sh`. To stop it, run `~/bootleg/scripts/run-server.sh stop`.

## Logs and settings

- **Server log:** `~/bootleg-logs/server.log` inside Ubuntu. When the log grows past about 5 MB, the old part moves to `server.log.1`. In Windows File Explorer the log is at `\\wsl$\Ubuntu\home\<your Linux user>\bootleg-logs`.
- **App settings:** `%APPDATA%\app.bootleg.desktop\config.json`. Quit the app before you edit this file. These settings are available:
  - `serverUrl`
  - `manageServer`: set to `false` if the app should never start or stop the server.
  - `wslDistro` (default `Ubuntu`)
  - `serverScript`

## Uninstall

1. Right-click the tray icon and click **Quit Bootleg**.
2. Open **Settings → Apps → Installed apps**.
3. Find **Bootleg**, click **…**, then click **Uninstall**.

Uninstalling does not touch your music library or the server in WSL. To also remove the app settings, delete the folder `%APPDATA%\app.bootleg.desktop`.

## For developers

- `src/` is the launcher page. It is a copy of `mobile/www/core.js` plus a Tauri version of the launcher.
- `src-tauri/` is the Rust app (tray, window, server control).
- `.github/workflows/desktop.yml` builds the installer on `windows-latest`.
- The tray's player controls call `window.bootlegDesktop` in the web app (`frontend/src/player/desktopBridge.ts`). That code reaches the app only after the frontend is rebuilt into `~/bootleg-live`.
