// API-login-then-browser: cookie set through request context, then the browser is authenticated.
import path from 'node:path';
import { engine, BASE, VIEWPORTS, evidenceDir, watch, check, finish, apiLogin } from '../lib.mjs';

const results = [];
const dir = evidenceDir('login-api');
const browser = await engine.launch();
const ctx = await browser.newContext(VIEWPORTS.desktop);

const anon = await ctx.request.get(`${BASE}/api/auth/me`);
check(results, 'anonymous /api/auth/me is 401', anon.status() === 401, `status ${anon.status()}`);

const user = await apiLogin(ctx);
const cookies = await ctx.cookies(BASE);
check(results, 'bootleg_session cookie in browser context', cookies.some((c) => c.name === 'bootleg_session' && c.httpOnly));

const page = await ctx.newPage();
const errs = [];
watch(page, errs);
await page.goto(BASE + '/', { waitUntil: 'networkidle' });
// Same-origin fetch from the page proves the browser (not just the request context) carries the cookie.
const me = await page.evaluate(async () => {
  const r = await fetch('/api/auth/me');
  return { status: r.status, body: await r.json() };
});
check(results, 'page fetch /api/auth/me is 200 as logged-in user', me.status === 200 && me.body.username === user.username, JSON.stringify(me.body));
await page.getByRole('navigation', { name: 'Primary' }).locator('visible=true').waitFor();
await page.screenshot({ animations: 'disabled', path: path.join(dir, 'authed-home.png') });
check(results, 'no console errors / failed requests', errs.length === 0, errs.join(' | '));
await browser.close();
finish('login-api', results);
