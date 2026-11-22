// Shared helpers. Env: BASE_URL, VERIFY_USER, VERIFY_PASS, VERIFY_EVIDENCE, RUN_ID, BROWSER=chromium|webkit
import { chromium, webkit, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

export const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8790';
export const USER = process.env.VERIFY_USER ?? 'verify';
export const PASS = process.env.VERIFY_PASS ?? 'verify-pass-123';
export const RUN = process.env.RUN_ID ?? new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
export const EVID = process.env.VERIFY_EVIDENCE ?? path.resolve('../evidence');
const wk = (process.env.BROWSER ?? 'chromium') === 'webkit';
// Headless Chromium screenshots hang on GPU-less/WSL hosts without these flags.
export const launchArgs = wk ? [] : ['--disable-gpu', '--disable-software-rasterizer'];
export const engine = { launch: () => (wk ? webkit : chromium).launch({ args: launchArgs }) };

export const VIEWPORTS = {
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
};

export function evidenceDir(feature) {
  const d = path.join(EVID, RUN, feature);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** Collects console errors and failed same-origin requests so a "renders" proof also proves "no errors". */
export function watch(page, log) {
  page.on('console', (m) => m.type() === 'error' && log.push(`console.error: ${m.text()}`));
  page.on('pageerror', (e) => log.push(`pageerror: ${e.message}`));
  page.on('response', (r) => r.url().startsWith(BASE) && r.status() >= 400 && log.push(`http ${r.status()} ${r.url()}`));
}

/** Log in via Playwright's request context (cookie lands in the browser context). */
export async function apiLogin(context) {
  const res = await context.request.post(`${BASE}/api/auth/login`, { data: { username: USER, password: PASS } });
  if (!res.ok()) throw new Error(`login failed: ${res.status()} ${await res.text()}`);
  return res.json();
}

export function check(results, name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`);
}

export function finish(feature, results, extra = {}) {
  const dir = evidenceDir(feature);
  fs.writeFileSync(path.join(dir, `${extra.name ?? 'result'}.json`), JSON.stringify(results, null, 2));
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
