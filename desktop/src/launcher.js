// Launcher page bundled in the desktop app. The Rust side owns the server address, checks
// /api/health (the server sends no CORS headers, so the page cannot fetch it itself) and starts
// the server in WSL when needed. Once the server answers, the window navigates to it.
import { candidates } from './core.js';

// How long to wait for a server the app just started (first start after boot can be slow).
const START_TIMEOUT_MS = 120000;
const POLL_MS = 1000;
// Keep "Change server" on screen briefly even when the server answers at once.
const MIN_CONNECT_MS = 600;

const $ = (id) => document.getElementById(id);
const invoke = async (cmd, args) => window.__TAURI__.core.invoke(cmd, args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const healthy = (url) => invoke('check_health', { url }).catch(() => false);

let attempt = 0; // bumped whenever the user leaves the connecting view

function show(view) {
  for (const v of ['connecting', 'failed', 'setup']) $(v).hidden = v !== view;
}

function open(url) {
  window.location.replace(`${url}/`);
}

async function showSetup(message = '') {
  attempt++;
  const input = $('address');
  if (!input.value) {
    const info = await invoke('launcher_info').catch(() => null);
    if (info) input.value = info.url;
  }
  $('setup-error').textContent = message;
  $('setup-error').hidden = !message;
  show('setup');
  input.focus();
}

function showFailed(url, reason) {
  $('failed-address').textContent = url;
  $('failed-reason').textContent = reason;
  show('failed');
}

async function connect() {
  const mine = ++attempt;
  let info;
  try {
    info = await invoke('launcher_init');
  } catch (err) {
    return showFailed('', `Bootleg could not start: ${err?.message ?? err}`);
  }
  $('connecting-title').textContent = info.starting ? 'Starting server…' : 'Connecting';
  $('connecting-address').textContent = info.url;
  show('connecting');
  const deadline = Date.now() + (info.managed ? START_TIMEOUT_MS : 0);
  const [first] = await Promise.all([healthy(info.url), sleep(MIN_CONNECT_MS)]);
  let ok = first;
  while (!ok && Date.now() < deadline && mine === attempt) {
    await sleep(POLL_MS);
    ok = await healthy(info.url);
  }
  if (mine !== attempt) return;
  if (ok) return open(info.url);
  showFailed(
    info.url,
    info.managed
      ? 'The server did not start. Try again, or check the log ~/bootleg-logs/server.log in Ubuntu.'
      : 'The server did not answer. Check that the PC is on, Bootleg is running and Tailscale is connected.',
  );
}

async function onSubmit(event) {
  event.preventDefault();
  const list = candidates($('address').value);
  if (!list.length) return showSetup('That does not look like a server address. Example: localhost:8000');
  const button = $('connect');
  button.disabled = true;
  button.textContent = 'Checking…';
  $('setup-error').hidden = true;
  try {
    for (const url of list) {
      if (await healthy(url)) {
        await invoke('set_server_url', { url });
        return open(url);
      }
    }
    // Nothing answers. For this PC that is normal while the server is off: save and start it.
    const local = list.find((u) => /^https?:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(u));
    if (local) {
      await invoke('set_server_url', { url: local });
      return connect();
    }
    showSetup(`No Bootleg server answered at ${list.join(', ')}. Check the address, and that Tailscale is on.`);
  } finally {
    button.disabled = false;
    button.textContent = 'Connect';
  }
}

function start() {
  $('setup-form').addEventListener('submit', onSubmit);
  $('retry').addEventListener('click', () => connect());
  for (const id of ['change-from-connecting', 'change-from-failed']) $(id).addEventListener('click', () => showSetup());
  if (new URLSearchParams(window.location.search).has('setup')) showSetup();
  else connect();
}

start();
