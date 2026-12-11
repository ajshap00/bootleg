# Bootleg for iPhone

This folder makes Bootleg a real iPhone app instead of a Safari web app. The app is a thin shell: it
opens your own Bootleg server (your PC today, maybe a mini PC later) inside a native window. The
music, library and settings all still come from the server.

What the app adds over the Safari version:

- Music keeps playing when the phone is locked or you switch apps.
- The lock screen, Control Center and CarPlay show the song and play/pause/next/previous.
- An app icon with its own place on the home screen.

The lock screen, background and CarPlay behavior has not been tested on a real iPhone yet. Check
it after the first install.

You need no Mac. GitHub builds the app for you, and a free tool on your Windows PC puts it on your
iPhone. There is no App Store and no paid Apple developer account.

## How it fits together

1. GitHub Actions builds `Bootleg.ipa` (the app file) on a Mac in the cloud.
2. You download `Bootleg.ipa`.
3. AltStore signs it with your free Apple ID and installs it on your iPhone.
4. Every 7 days the signature runs out. AltStore renews it for you.

## One-time setup on the PC

1. Install **iTunes** and **iCloud** for Windows **from apple.com**, not from the Microsoft Store.
   AltServer needs the apple.com versions.
2. Download **AltServer for Windows** from <https://altstore.io>. Unzip `AltInstaller.zip` and run
   `Setup.exe`.
3. Start AltServer: search for it in the taskbar, right-click and choose **Run as administrator**.
   Allow private network access if Windows asks. It sits as a diamond icon in the system tray
   (bottom-right, near the clock).
4. Connect the iPhone to the PC with a cable. On the iPhone, tap **Trust** and enter your passcode.
5. Sign in to iTunes with your Apple ID. Select the iPhone and turn on **Sync with this iPhone over Wi-Fi**. Then AltServer can
   reach the phone without the cable later.
6. Click the AltServer tray icon, choose **Install AltStore**, then pick your iPhone.
7. Sign in with your Apple ID. A free account works. The password goes only to Apple.
8. On the iPhone, open **Settings > General > VPN & Device Management** (on older iOS: **Profiles &
   Device Management**). Tap your Apple ID and then
   **Trust**.
9. Turn on Developer Mode: **Settings > Privacy & Security > Developer Mode**, switch it on, and let
   the phone restart. Confirm when it asks. (The switch appears only after the first sideloaded app
   is on the phone.)

AltStore is now an app on your iPhone.

> SideStore is an alternative to AltStore that can refresh apps without the PC, through a VPN
> trick on the phone. Its setup is longer. If you want it, follow <https://sidestore.io>. The
> install steps below are the same once it works.

## Get the app file (Bootleg.ipa)

The workflow `.github/workflows/ios.yml` builds the app. It runs by itself when something in
`mobile/` changes on the `main` branch. You can also start it by hand: on GitHub, open
**Actions > iOS app > Run workflow**.

When the run is green, get `Bootleg.ipa` in one of two ways:

- **Easiest, on the iPhone:** open the repository's **Releases** page in Safari, find
  **Bootleg iOS (latest)** and tap `Bootleg.ipa`. Safari saves it to the Files app (Downloads).
  If the repository is private, sign in to GitHub in Safari first.
- **From the run itself:** open the run on GitHub and download the `Bootleg-ipa` artifact. It
  arrives as a `.zip`. Unzip it on the PC to get `Bootleg.ipa`, then move it to the iPhone (for
  example through iCloud Drive).

## Install Bootleg on the iPhone

1. Make sure AltServer is running on the PC and the phone is on the same Wi-Fi (or on the cable).
2. Open **AltStore** on the iPhone and go to **My Apps**.
3. Tap **+** at the top and choose `Bootleg.ipa` in Files.
4. Wait for the install to finish. Bootleg appears on the home screen.

To update later, do the same steps with the new `Bootleg.ipa`. Your server address stays saved.

## First launch: connect to your server

1. Install **Tailscale** on the iPhone and sign in to the same Tailscale account as the PC. (Skip
   this if you only use Bootleg at home on Wi-Fi.)
2. Open Bootleg. It asks for your server address. Enter one of these:
   - the PC's Tailscale name, for example `my-pc` (the app tries `http://my-pc:8000` first)
   - the full Tailscale name, for example `my-pc.tail1234.ts.net`
   - a home-network address, for example `192.168.1.20:8000`
3. Tap **Connect**. The app checks that a Bootleg server answers there, saves the address and opens
   it. Sign in as usual.
4. If iOS asks to find devices on your local network, tap **Allow**.

From then on the app opens your server directly.

**Changing the server** (for example after moving to a mini PC):

- When the app opens, it shows **Connecting** with a **Change server** button for a moment. Tap it.
- If the server cannot be reached, the app shows **Try again** and **Change server**.

## The 7-day refresh

Apps signed with a free Apple ID stop opening after 7 days. AltStore renews them:

- **Automatic:** AltStore refreshes in the background when the iPhone and the PC are on the same
  Wi-Fi and AltServer is running on the PC. Leave AltServer running (it can start with Windows:
  right-click its tray icon).
- **By hand:** open AltStore > **My Apps** > **Refresh All** while AltServer is running.

If you miss it, Bootleg will not open until you refresh. Nothing is lost: refresh and open it again.

## Limits of a free Apple ID

- At most **3 sideloaded apps** at a time, and AltStore itself is one of them. So Bootleg plus one
  other.
- Every app must be refreshed at least **once every 7 days** (see above).
- At most 10 new app IDs per week. Reinstalling the same app does not use a new one.

## Offline downloads in the app (optional)

Bootleg's offline downloads need the server's exact domain built into the app (Apple calls this
"App-Bound Domains"). They also need an `https://` address, so use your Tailscale HTTPS name
(`https://my-pc.tail1234.ts.net`, set up with `tailscale serve`). They do not work with
`http://my-pc:8000` or a home IP address.

To turn downloads on:

1. On GitHub, open **Actions > iOS app > Run workflow**.
2. In **app_bound_domains**, enter the domain only, for example `my-pc.tail1234.ts.net`. Separate
   several with commas (at most 9).
3. Run it and install the new `Bootleg.ipa`.

To keep the setting for automatic builds too, add a repository variable named
`IOS_APP_BOUND_DOMAINS` with the same value (**Settings > Secrets and variables > Actions >
Variables**).

With downloads on, the app also opens without a connection (or with the PC off): when the server
does not answer, it opens the copy saved on the phone, where downloaded songs play. Open the app
once while connected after installing, so that copy is saved.

When domains are set, the app can only open those domains. Change the list (and rebuild) if you
move the server to a new name. Leave it empty and everything except offline downloads still works.

## For developers

- `www/` is the bundled launcher (`index.html`, `launcher.js`, `core.js`). `npm test` runs its unit
  tests.
- `capacitor.config.json` sets the app name, the bundle ID (`com.bootleg.app`; AltStore changes it
  when it signs) and allows the webview to open any server address.
- `ios/` is the Xcode project (Capacitor 8, Swift Package Manager, no CocoaPods). Native changes:
  - `AppDelegate.swift`: the `.playback` audio session.
  - `Info.plist`: background audio, plain-http access for Tailscale, and the local-network prompt.
  - The app icon and the dark splash screen.
- `scripts/app-bound-domains.mjs`: the workflow uses it to turn on App-Bound Domains.
- After you edit `www/` or `capacitor.config.json`, run `npx cap sync ios`. CI runs it on every
  build.
- The launcher checks the server with Capacitor's native HTTP. The server sends no CORS headers,
  and the launcher runs at `capacitor://localhost`.
- Lock screen and CarPlay controls come from the web app's `navigator.mediaSession` code. WebKit
  turns on the Media Session API by default (`MediaSessionEnabled`, `defaultValue: true` in
  WebKit's `UnifiedWebPreferences.yaml`; turned on by default in WebKit bug 224822, 2021), and that
  includes app webviews, so no native
  Now Playing code is needed.
- Capacitor itself sets inline playback and autoplay without a tap in the webview, so no config
  key is needed for those.
- Build cost: a build takes roughly 5 to 10 minutes on a macOS runner. That is free on a public
  repository. On a private repository, GitHub counts macOS minutes at 10 times the normal rate
  against the free monthly allowance.
