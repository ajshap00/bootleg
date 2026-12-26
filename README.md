# Bootleg

Bootleg is a private music streaming app that you run yourself. You open it in a browser on your computer or install it on your iPhone like an app (a "PWA"). It searches YouTube Music, plays songs, and keeps your library, playlists, history and shares. It is built to feel as smooth as Spotify or Apple Music, not like a YouTube tab.

It is for you and a few friends. There is no public sign-up, and every user is created by hand.

More detail for developers: [API reference](docs/API.md) and [architecture](docs/ARCHITECTURE.md).

## What you need

- Python 3.11 or newer. It is tested on Python 3.14.
- Node.js 20 or newer. You need it to build the web app. You also need it every time the app runs, because yt-dlp (the part that fetches audio) uses Node to solve YouTube's JavaScript challenges. The `yt-dlp-ejs` Python package is part of that and is installed for you by `requirements.txt`.
- An internet connection on the machine that runs the server.

Check your versions:

```bash
python3 --version
node --version
```

## Quick start (no Docker)

Run these from the folder that contains this README.

```bash
# 1. Backend: make a private Python environment and install packages
cd backend
python3 -m venv .venv
source .venv/bin/activate          # Windows: see "Windows, macOS, Linux notes" below
pip install -r requirements.txt

# 2. Frontend: build the web app (the server serves the result from frontend/dist)
cd ../frontend
npm ci
npm run build

# 3. Create the first user. The first user is always an admin.
cd ../backend
python -m app.manage adduser yourname      # it asks for a password twice

# 4. Start the server
uvicorn app.main:app --host 0.0.0.0 --port 8000 --timeout-graceful-shutdown 5
```

Open <http://localhost:8000> and log in. Stop the server with Ctrl+C. To start it again later, activate the venv and run the `uvicorn` line from the `backend` folder.

Your data (database and cover images) is stored in `backend/data/` by default. Back that folder up.

### Settings (environment variables)

All optional. Set them before starting the server.

| Variable | Default | What it does |
|---|---|---|
| `BOOTLEG_DATA_DIR` | `backend/data` | Folder for the database and cover images |
| `BOOTLEG_DB` | `<data dir>/bootleg.db` | Path of the SQLite database file, if you want it elsewhere |
| `BOOTLEG_SECURE_COOKIE` | off | Set to `1` only when you reach the app over HTTPS |
| `BOOTLEG_HOST` | `0.0.0.0` | Address the server listens on (used by the Docker image) |
| `BOOTLEG_PORT` | `8000` | Port (used by the Docker image) |
| `BOOTLEG_FRONTEND_DIST` | `frontend/dist` | Where the built web app is |
| `BOOTLEG_WIKI_CONTACT` | not set | URL or e-mail sent to Wikipedia so the Unofficial releases list can be checked against it (see [Unofficial releases](#unofficial-releases)) |
| `BOOTLEG_YTDLP_AUTO_UPDATE` | on | Set to `0` to stop the server updating yt-dlp by itself |
| `BOOTLEG_YTDLP_UPDATE_DELAY` | `120` | Seconds after startup before the first yt-dlp check |

Example: `BOOTLEG_DATA_DIR=/srv/bootleg-data uvicorn app.main:app --host 0.0.0.0 --port 8000`

You can also put settings in `backend/.env`, one `NAME=value` per line (for example `BOOTLEG_WIKI_CONTACT=you@example.com`). That file is not tracked by git, and real environment variables take priority.

Note: `uvicorn` itself takes `--host` and `--port` on the command line. `BOOTLEG_HOST` and `BOOTLEG_PORT` are only read by the Docker command.

## Docker

The Docker files are written but have not been run on the development machine. If something fails, please treat it as a bug in the files and not in your setup.

```bash
docker compose up -d --build
docker compose exec bootleg python -m app.manage adduser yourname
```

Then open <http://localhost:8000>. Data lives in a Docker volume called `bootleg-data`. The image includes Node.js and the build of the web app. Update with `git pull` (or copy new files) and `docker compose up -d --build`.

## Development mode

Use two terminals. The backend reloads when you change Python files. The frontend reloads instantly when you change the web app.

```bash
# terminal 1
cd backend && source .venv/bin/activate
uvicorn app.main:app --reload --port 8000

# terminal 2
cd frontend
npm ci
npm run dev
```

Open the address Vite prints (usually <http://localhost:5173>). Vite forwards `/api` to the backend at `http://127.0.0.1:8000`. If your backend is somewhere else, start Vite with `BOOTLEG_API=http://host:port npm run dev`.

Useful frontend commands: `npm run typecheck`, `npm run lint`, `npm run build`.

## Windows, macOS, Linux notes

### Activating the venv

| System | Command (from `backend`) |
|---|---|
| Linux, macOS | `source .venv/bin/activate` |
| Windows PowerShell | `.venv\Scripts\Activate.ps1` |
| Windows cmd | `.venv\Scripts\activate.bat` |

On Windows use `python` instead of `python3`. If PowerShell blocks the script, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

### Keeping it running

Closing the terminal stops the server. To run it in the background and after reboots:

**Linux / Raspberry Pi (systemd).** Save as `/etc/systemd/system/bootleg.service`, changing the user and paths:

```ini
[Unit]
Description=Bootleg
After=network-online.target
Wants=network-online.target

[Service]
User=pi
WorkingDirectory=/home/pi/bootleg/backend
Environment=BOOTLEG_DATA_DIR=/home/pi/bootleg-data
ExecStart=/home/pi/bootleg/backend/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --timeout-graceful-shutdown 5
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Then `sudo systemctl daemon-reload && sudo systemctl enable --now bootleg`. Logs: `journalctl -u bootleg -f`. Node.js must be on the service's PATH (installed system-wide, not only through nvm).

**macOS (launchd).** Write a plist in `~/Library/LaunchAgents/` that runs the same `uvicorn` command with `RunAtLoad` and `KeepAlive` set to true, then `launchctl load` it.

**Windows.** Either create a Task Scheduler task that runs `.venv\Scripts\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000 --timeout-graceful-shutdown 5` at startup (start in the `backend` folder), or wrap that command as a service with [NSSM](https://nssm.cc/).

Also make sure the computer does not go to sleep, or the music stops.

## Use it away from home with Tailscale

[Tailscale](https://tailscale.com) makes a private network between your own devices. Nothing is exposed to the public internet.

1. Install Tailscale on the computer that runs Bootleg and on your phone. Sign in to the same account on both.
2. Find the server's Tailscale name (for example `mypc` or `mypc.tailnet-name.ts.net`) in the Tailscale app.
3. On your phone open `http://<tailscale-name>:8000`.

Plain `http://` is fine here. Tailscale already encrypts the traffic between your devices, and only your devices can reach it.

HTTPS (needed for Downloads): on the server run `tailscale serve --bg 8000` (see Tailscale's docs for your version), open the `https://...ts.net` address it shows, and start Bootleg with `BOOTLEG_SECURE_COOKIE=1`. Do not set that flag if you use plain `http://`, or you will not be able to log in.

## Adding users

- Command line: `python -m app.manage adduser friendname` (add `--admin` to make an admin). In Docker: `docker compose exec bootleg python -m app.manage adduser friendname`.
- In the app: Settings, then Admin (admins only), then add a user.

## When playback breaks: update yt-dlp

YouTube changes often. When songs skip, fail to start or searches error out, the usual fix is a newer yt-dlp. The server now does this by itself: it checks for a newer yt-dlp two minutes after startup and then once a day, and also right after a stream fails the way an old yt-dlp does (at most once an hour). Set `BOOTLEG_YTDLP_AUTO_UPDATE=0` to turn that off. To update by hand, pick one:

- In the app: Settings, Admin, Update yt-dlp.
- Command line: `python -m app.manage update-ytdlp`
- By hand: `pip install -U yt-dlp yt-dlp-ejs` (inside the venv)

Restart is normally not needed. The server reloads the new version by itself after the update. If it still fails after an update, restart the server once. With Docker, rebuild (`docker compose up -d --build`) to get a fresh version that survives container recreation.

## Install on iPhone

1. Connect the phone to Tailscale (or the same Wi-Fi) and open the Bootleg address in **Safari**. Other iPhone browsers cannot install web apps properly.
2. Tap Share, then Add to Home Screen, then Add.
3. Open Bootleg from the new icon. It runs full-screen like an app.

Playback notes: audio keeps playing when you switch apps or lock the screen, and the lock screen shows play, pause, next and previous. This depends on iOS behavior that cannot be tested on a computer, so it has not been checked on a real iPhone. See Troubleshooting if it stops.

## Downloads (offline listening)

Open an album, playlist, YouTube playlist, mixtape or unofficial tape and tap the download button (the arrow next to Shuffle). A ring shows progress; a filled circle means every song is on the phone. Tap it again to remove the download. Songs that are in several downloaded collections are stored once.

Downloaded music plays with no connection at all, and also when the server PC is off: the app itself, the pages of downloaded collections, their artwork and the songs are stored on the phone. Library, then Downloads lists everything with its size, the storage used and available, and Remove all. When you are offline, the Library shows only downloads, Search says it needs a connection, and songs that are not downloaded are skipped with a message.

How it works: a service worker (a small script the browser runs for the app) keeps copies in the browser's storage and answers from them when the server cannot be reached. Browsers allow this only over HTTPS, so open Bootleg through your Tailscale HTTPS address (`tailscale serve`, see "Use it away from home with Tailscale"). Over plain `http://` the download buttons do not appear and everything else works as before.

iPhone storage notes:
- Download from the home-screen app, not a Safari tab. Apps added to the home screen are not subject to Safari's rule that deletes website data after 7 days without use, and the app and Safari have separate storage.
- Space is large but limited (roughly a share of the phone's free space). If it fills up, the download stops, the collection is marked incomplete and a message says so. Remove something and tap Retry.
- If iOS ever clears the storage anyway, the app notices on the next start and downloads the missing songs again when you are online.
- An album is about 3 to 4 MB per song; a long mixtape can be 100 MB or more.

Offline playback on a real iPhone (including the lock screen and background audio for downloaded songs) has not been tested yet.

## Equalizer

Settings, Equalizer. Turn it on, then pick a preset (Flat, Bass Boost, Bass Reducer, Treble Boost, Vocal, Rock, Hip-Hop, Electronic, Acoustic, Loudness) or drag the 10 bands (32 Hz to 16 kHz, -12 to +12 dB). Editing a band switches to Custom, and Custom remembers your last curve. The app lowers the overall level a little when you boost, so loud songs do not distort. Settings are saved per device.

On a computer the equalizer works normally, including with crossfade.

On iPhone and iPad the equalizer is marked Experimental and is off by default. While it is on, playback may stop when you switch apps, lock the screen or use CarPlay, because iOS can pause the audio processing that the equalizer needs. Turning it off sets every band to flat, but normal background playback only comes back after you close and reopen the app. This has not been tested on a real iPhone.

## Keyboard shortcuts (desktop)

| Key | Action |
|---|---|
| Space | Play / pause |
| N / P | Next / previous track |
| Left / Right | Back / forward 5 seconds |
| Shift + Left / Right | Previous / next track |
| Up / Down | Volume up / down |
| M | Mute |
| S | Shuffle |
| R | Repeat |
| L | Like current track |
| Ctrl+K (Cmd+K on Mac) | Command palette |
| / | Search |
| Q | Toggle queue |
| Shift + L | Toggle lyrics |
| ? | Show this cheat sheet |

## Mixtapes

A mixtape is a long video (a DJ set, a full album upload, a compilation) split into separate tracks.

1. Search for it. Long results show an **Open as mixtape** button.
2. Bootleg builds the tracklist from the video's chapters, or from timestamps in its description. A badge shows which one it used: Chapters, From description, or Edited. If it finds nothing, you get No tracklist and can play the whole video.
3. Tap Play to play track by track, with next and previous working as usual.
4. To fix or add a tracklist, use the Edit tracklist button: change start times, titles and artists, reorder or remove rows, and save. Reset to detected goes back to the automatic version.

## Unofficial releases

Artist pages have an **Unofficial releases** row: mixtapes that are not on streaming services. The list comes from [MusicBrainz](https://musicbrainz.org), a free public music database, checked against the artist's Wikipedia discography. Only tapes the artist really released are shown: fan-made compilations and bootlegs are left out, and so are tapes that are on YouTube Music.

The Wikipedia check needs a contact address, because Wikipedia refuses automated requests without one. Set `BOOTLEG_WIKI_CONTACT` to a URL or e-mail address you are happy to share with Wikipedia. Without it, Bootleg uses MusicBrainz alone and keeps only tapes that MusicBrainz marks as official or promotional releases. That list is shorter on fakes than before but can still include some fan compilations.

Tap a tape and Bootleg looks for it on SoundCloud first (a set of the whole tape, then one full-length upload with a tracklist), then on YouTube. If there is a full-length upload with a tracklist, it opens in mixtape mode. Otherwise Bootleg finds each song one by one (SoundCloud first, then YouTube) and lists any it could not find. The first open takes a few seconds (up to about 20 for long tapes); after that it is saved for a week.

Privacy note: this sends artist names and MusicBrainz ids to musicbrainz.org (and cover requests to coverartarchive.org). When `BOOTLEG_WIKI_CONTACT` is set, it also sends the artist's Wikidata id and Wikipedia article names to wikidata.org and wikipedia.org, together with the contact you set. Nothing else about you or your account is sent.

## SoundCloud

Search has a **SoundCloud** section (sets and uploads) above the plain YouTube results. Official songs still come from YouTube Music first; SoundCloud is preferred for unofficial material: mixtapes, leaks, fan sets and artists' own uploads. Unofficial tapes and imported local files / songs that are not on YouTube Music also try SoundCloud before plain YouTube.

- Only uploads that play in full are shown. Label uploads that SoundCloud encrypts (DRM) or limits to a 30-second Go+ preview are hidden.
- Most SoundCloud audio comes in small pieces. Bootleg joins them into one file in `<data dir>/sc-cache/` (up to 2 GB, oldest removed first) while the song plays, so seeking and the lock screen work like any other song.
- Privacy note: your SoundCloud searches, the tracks you play and your server's IP address go to SoundCloud. No account or personal data is sent.
- Bootleg uses SoundCloud's public web API the way its website does (with the website's `client_id`), not an official API key. SoundCloud can change or block this at any time, and its terms of use do not allow this kind of access. If SoundCloud stops working, the rest of Bootleg keeps working; the SoundCloud section is just empty.

## Lyrics sources

Lyrics come from LRCLIB first. When LRCLIB has no time-synced version, Bootleg also asks Lrcmux, NetEase and YouTube Music at the same time and shows the first synced result it finds. Genius and AZLyrics are the last resort for plain lyrics. The Lrcmux and NetEase lookups are adapted from [Lyrica](https://github.com/Wilooper/Lyrica) (MIT License) and run inside the Bootleg backend, so no extra service is needed. See `backend/app/lyrics_providers/LICENSE-LYRICA`.

## Importing playlists

Open the Import page.

- **YouTube or YouTube Music:** paste the playlist link.
- **Spotify:** use [Exportify](https://exportify.net) to export your playlist as a CSV file, then drop that file on the Spotify card (up to 5 MB and 1000 songs). Bootleg finds matches on YouTube Music. You review every match and can fix wrong ones before anything is saved.

## Importing your Spotify listening history

Bootleg can add your past Spotify plays to Stats and History, so your top artists and songs include years of listening from before you used Bootleg.

1. On spotify.com, open **Account**, then **Privacy settings** (Security and privacy), then **Download your data**.
2. Tick **Extended streaming history** and request it. Spotify emails you when it is ready. This can take up to 30 days.
3. Upload the zip from that email (or the `Streaming_History_Audio_*.json` files in it) on the Import page.

The quicker **Account data** download (a few days) also works, but it holds only the last year. If you upload both, the extended history wins where they overlap.

- Only plays of 30 seconds or more count, like on Spotify. Podcasts are skipped.
- Uploading the same files again does not double-count. A newer export adds only the new plays.
- You can undo the whole import from the same card. Plays you made in Bootleg are kept.
- Imported songs play through a YouTube Music or SoundCloud match found when you press play.

Stats has an **All time** range for everything, including imported plays.

## Troubleshooting

| Problem | What to try |
|---|---|
| Unofficial tapes show many "Not found" songs | YouTube may be limiting searches from your server for a while. Try again later; partial results are not saved. |
| Songs skip, never start, or search fails | Update yt-dlp (section above). Check `node --version` works on the server. |
| Everything fails right after install | Node.js 20+ is missing from the server's PATH. yt-dlp needs it. |
| Music stops after the iPhone locks or after a long pause | A known iOS limit on web apps. Reopen the app and press play. Keeping the app in the background for hours is not reliable on iOS. |
| Cannot log in, no error | You set `BOOTLEG_SECURE_COOKIE=1` but use `http://`. Remove it, or use the HTTPS address. |
| Too many login attempts | Wait a few minutes. Failed logins are rate limited. |
| Phone cannot reach the server | Check Tailscale is on for both devices, the server is running on `0.0.0.0`, and the firewall allows port 8000. |
| Page looks old after an update | Rebuild with `npm run build` in `frontend`, then reload. The server serves what is in `frontend/dist`. |

## Tests and verification

Backend tests (from `backend`, venv active):

```bash
python -m pytest
```

Frontend checks (from `frontend`): `npm run typecheck` and `npm run lint`. The service worker's Range logic has its own tests: `node --test sw/range.test.mjs`.

Browser checks: the project has a "verify" skill in `.claude/skills/verify/` for Claude Code. It starts a throw-away copy of the app on its own port and data folder, then runs scripted browser journeys with Playwright (Chromium and WebKit, phone and desktop sizes). It cannot replace a test on a real iPhone. Setup and use are described in `.claude/skills/verify/SKILL.md`.

## Project layout

```
backend/
  app/            FastAPI server: auth, YouTube access, streaming, database, CLI (manage.py)
  tests/          pytest tests
  requirements.txt
  Dockerfile
frontend/
  src/
    features/     one folder per screen area (search, album, library, mixtape, ...)
    player/       audio engine, queue, media session, keyboard
    design/       design tokens and motion
    ui/           shared components
  package.json
docs/             API.md and ARCHITECTURE.md
docker-compose.yml
```
