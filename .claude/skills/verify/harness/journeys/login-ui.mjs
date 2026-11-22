// Login page UI: gate redirect, wrong password error, successful sign-in. Viewports: mobile + desktop.
import path from 'node:path';
import { engine, BASE, USER, PASS, VIEWPORTS, evidenceDir, watch, check, finish } from '../lib.mjs';

const results = [];
const dir = evidenceDir('login-ui');
const browser = await engine.launch();
const me = (page) => page.evaluate(async () => (await fetch('/api/auth/me')).status);
for (const [name, opts] of Object.entries(VIEWPORTS)) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  const errs = [];
  watch(page, errs);
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.waitForURL('**/login', { timeout: 10000 }).catch(() => {});
  check(results, `${name}: / redirects to /login`, new URL(page.url()).pathname === '/login', page.url());
  await page.getByLabel('Username').waitFor();
  await page.screenshot({ animations: 'disabled', path: path.join(dir, `${name}-login.png`) });
  await page.getByLabel('Username').fill(USER);
  await page.getByLabel('Password').fill('wrong-password-xyz');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const alert = page.getByRole('alert').filter({ hasText: /\S/ });
  await alert.waitFor({ timeout: 8000 }).catch(() => {});
  check(results, `${name}: wrong password shows error text`, /wrong username or password/i.test((await alert.textContent().catch(() => '')) ?? ''));
  check(results, `${name}: still on /login and anon (me 401)`, new URL(page.url()).pathname === '/login' && (await me(page)) === 401);
  await page.screenshot({ animations: 'disabled', path: path.join(dir, `${name}-login-error.png`) });
  await page.getByLabel('Password').fill(PASS);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(BASE + '/', { timeout: 10000 }).catch(() => {});
  check(results, `${name}: good credentials land on /`, new URL(page.url()).pathname === '/', page.url());
  check(results, `${name}: /api/auth/me is 200 after sign in`, (await me(page)) === 200);
  await page.getByRole('navigation', { name: 'Primary' }).locator('visible=true').waitFor({ timeout: 8000 }).catch(() => {});
  await page.screenshot({ animations: 'disabled', path: path.join(dir, `${name}-home-after-login.png`) });
  // 401s from the deliberate bad login and the anon probe are expected.
  const bad = errs.filter((e) => !/http 401 .*\/api\/auth\/(login|me)/.test(e) && !/status of 401/.test(e));
  check(results, `${name}: no unexpected console errors / failed requests`, bad.length === 0, bad.join(' | '));
  await ctx.close();
}
await browser.close();
finish('login-ui', results);
