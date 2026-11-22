// App shell renders at mobile + desktop. Usage: node journeys/shell.mjs  (BROWSER=webkit for WebKit)
import fs from 'node:fs';
import path from 'node:path';
import { engine, BASE, VIEWPORTS, evidenceDir, watch, check, finish, apiLogin } from '../lib.mjs';

const results = [];
const dir = evidenceDir('shell');
const browser = await engine.launch();
for (const [name, opts] of Object.entries(VIEWPORTS)) {
  const ctx = await browser.newContext(opts);
  await apiLogin(ctx); // shell may be auth-gated once real login lands
  const page = await ctx.newPage();
  const errs = [];
  watch(page, errs);
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.getByRole('navigation', { name: 'Primary' }).first().waitFor({ timeout: 10000 });
  check(results, `${name}: title is Bootleg`, (await page.title()) === 'Bootleg');
  const nav = page.getByRole('navigation', { name: 'Primary' }).locator('visible=true');
  check(results, `${name}: exactly one visible Primary nav`, (await nav.count()) === 1);
  for (const label of ['Home', 'Search', 'Library']) {
    check(results, `${name}: nav link ${label}`, await nav.getByRole('link', { name: label }).isVisible());
  }
  await nav.getByRole('link', { name: 'Search' }).click();
  await page.waitForURL('**/search');
  check(results, `${name}: Search link navigates to /search`, new URL(page.url()).pathname === '/search');
  await page.waitForFunction(() => [...document.querySelectorAll('a[aria-current="page"]')].some((a) => a.textContent.includes('Search')), null, { timeout: 5000 }).catch(() => {});
  check(results, `${name}: Search link is aria-current`, (await nav.getByRole('link', { name: 'Search' }).getAttribute('aria-current')) === 'page');
  const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  check(results, `${name}: no horizontal overflow`, noOverflow);
  await page.screenshot({ animations: "disabled", path: path.join(dir, `${name}-search.png`) });
  await page.getByRole('navigation', { name: 'Primary' }).locator('visible=true').getByRole('link', { name: 'Home' }).click();
  await page.waitForURL(BASE + '/');
  await page.screenshot({ animations: "disabled", path: path.join(dir, `${name}-home.png`) });
  await fs.promises.writeFile(path.join(dir, `${name}-primary-nav.aria.yml`), await nav.ariaSnapshot());
  check(results, `${name}: no console errors / failed requests`, errs.length === 0, errs.join(' | '));
  await ctx.close();
}
await browser.close();
finish('shell', results);
