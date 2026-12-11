import { OPENED_KEY, STORAGE_KEY, canOpenOffline, candidates, isHealthy } from './core.js';

const TIMEOUT_MS = 6000;
// If the app lands back here this soon after opening the server, that page failed to load
// (Capacitor's server.errorPath sends navigation errors to this page). Do not bounce straight back.
const BOUNCE_MS = 20000;
const LAUNCHED_AT = 'bootleg.launchedAt';
// Keep "Change server" on screen briefly even when the server answers at once.
const MIN_CONNECT_MS = 800;

const $ = (id) => document.getElementById(id);
const store = {
  get: (k, s = localStorage) => {
    try {
      return s.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v, s = localStorage) => {
    try {
      s.setItem(k, v);
    } catch {
      /* storage blocked: still works for this session */
    }
  },
};

const withTimeout = (p) =>
  Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS + 500))]);

/** GET <origin>/api/health. In the app this goes through native HTTP: the launcher's
 * capacitor://localhost origin would otherwise hit CORS, which the server does not send. */
async function checkHealth(origin) {
  const url = `${origin}/api/health`;
  try {
    const cap = window.Capacitor;
    if (cap?.isNativePlatform?.() && typeof cap.nativePromise === 'function') {
      const res = await withTimeout(
        cap.nativePromise('CapacitorHttp', 'request', {
          url,
          method: 'GET',
          headers: {},
          connectTimeout: TIMEOUT_MS,
          readTimeout: TIMEOUT_MS,
          responseType: 'json',
        }),
      );
      return isHealthy(res?.status, res?.data);
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
      return isHealthy(res.status, await res.text());
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

function show(view) {
  for (const v of ['connecting', 'failed', 'setup']) $(v).hidden = v !== view;
}

function open(origin, answered = true) {
  if (answered) store.set(OPENED_KEY, origin);
  store.set(LAUNCHED_AT, String(Date.now()), sessionStorage);
  window.location.replace(`${origin}/`);
}

function showSetup(message = '') {
  const saved = store.get(STORAGE_KEY);
  const input = $('address');
  if (saved && !input.value) input.value = saved;
  $('setup-error').textContent = message;
  $('setup-error').hidden = !message;
  show('setup');
  input.focus();
}

function showFailed(origin, reason) {
  $('failed-address').textContent = origin;
  $('failed-reason').textContent = reason;
  show('failed');
}

async function connectSaved() {
  const origin = store.get(STORAGE_KEY);
  if (!origin) return showSetup();
  $('connecting-address').textContent = origin;
  show('connecting');
  const [ok] = await Promise.all([checkHealth(origin), new Promise((r) => setTimeout(r, MIN_CONNECT_MS))]);
  if (!$('connecting').hidden) {
    if (ok) open(origin);
    // Offline (or the PC is off): the cached app still plays downloads.
    else if (canOpenOffline(origin, store.get(OPENED_KEY))) open(origin, false);
    else showFailed(origin, 'The server did not answer. Check that the PC is on, Bootleg is running and Tailscale is connected on both devices.');
  }
}

async function onSubmit(event) {
  event.preventDefault();
  const typed = $('address').value;
  const list = candidates(typed);
  if (!list.length) return showSetup('That does not look like a server address. Example: http://my-pc:8000');
  const button = $('connect');
  button.disabled = true;
  button.textContent = 'Checking…';
  $('setup-error').hidden = true;
  try {
    for (const origin of list) {
      if (await checkHealth(origin)) {
        store.set(STORAGE_KEY, origin);
        return open(origin);
      }
    }
    showSetup(`No Bootleg server answered at ${list.join(', ')}. Check the address, and that Tailscale is on.`);
  } finally {
    button.disabled = false;
    button.textContent = 'Connect';
  }
}

function start() {
  $('setup-form').addEventListener('submit', onSubmit);
  $('retry').addEventListener('click', () => connectSaved());
  for (const id of ['change-from-connecting', 'change-from-failed']) $(id).addEventListener('click', () => showSetup());

  const saved = store.get(STORAGE_KEY);
  const launchedAt = Number(store.get(LAUNCHED_AT, sessionStorage) || 0);
  if (saved && Date.now() - launchedAt < BOUNCE_MS) {
    showFailed(saved, 'Bootleg could not open this server. It may have stopped or the connection dropped.');
  } else {
    connectSaved();
  }
}

start();
