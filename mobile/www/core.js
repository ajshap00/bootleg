// Pure helpers for the launcher. No DOM, no storage: unit-tested in Node (scripts/core.test.mjs).

export const STORAGE_KEY = 'bootleg.server';
export const DEFAULT_PORT = '8000';
/** The server origin the app last opened while it answered (its pages may be cached on the phone). */
export const OPENED_KEY = 'bootleg.openedOrigin';

/**
 * Turn what the user typed into the server addresses worth trying, best guess first.
 * "my-pc" -> http://my-pc:8000, http://my-pc, https://my-pc
 * "my-pc.tail1234.ts.net" -> https://… first (Tailscale serve/funnel), then http://…:8000
 * Anything with a scheme or a port is taken as written. Only the origin is kept.
 */
export function candidates(input) {
  const raw = String(input ?? '').trim().replace(/\/+$/, '');
  if (!raw || /\s/.test(raw)) return [];
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  const origin = (s) => {
    try {
      const u = new URL(s);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u.origin : null;
    } catch {
      return null;
    }
  };
  if (hasScheme) {
    const o = origin(raw);
    return o ? [o] : [];
  }
  // Without a scheme only "host", "host:port" or "host/path" make sense ("http:" or "javascript:x" do not).
  if (!/^[^:/]+(:\d+)?(\/.*)?$/.test(raw)) return [];
  const probe = origin(`http://${raw}`);
  if (!probe) return [];
  const host = new URL(probe).host; // keeps an explicit port
  const hasPort = /:\d+$/.test(host);
  let list;
  if (hasPort) list = [`http://${host}`];
  else if (/\.ts\.net$/i.test(host)) list = [`https://${host}`, `http://${host}:${DEFAULT_PORT}`];
  else list = [`http://${host}:${DEFAULT_PORT}`, `http://${host}`, `https://${host}`];
  return [...new Set(list.map(origin).filter(Boolean))];
}

/** True only for a Bootleg health reply: HTTP 200 with JSON {"ok": true}. */
export function isHealthy(status, data) {
  if (status !== 200) return false;
  let body = data;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return false;
    }
  }
  return !!body && typeof body === 'object' && body.ok === true;
}

/**
 * The server did not answer: open it anyway when its app may be cached on the phone, so downloaded
 * songs play offline. Only an https origin the app opened before can have a service worker (it
 * needs a secure context). If nothing is cached the page fails to load and Capacitor sends it
 * back to the launcher, which then shows "could not open this server".
 */
export function canOpenOffline(origin, openedBefore) {
  return !!origin && origin === openedBefore && /^https:\/\//i.test(origin);
}
