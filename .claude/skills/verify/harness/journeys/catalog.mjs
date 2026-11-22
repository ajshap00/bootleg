// Catalog: search -> song play, album page (sticky header, back restores scroll), artist page.
// Needs vite DEV server (window.__bootleg not required, but BASE_URL must be the vite port). Internet required.
import path from 'node:path';
import { engine, BASE, VIEWPORTS, evidenceDir, watch, check, finish, apiLogin } from '../lib.mjs';

const results = [];
const dir = evidenceDir('catalog');
const browser = await engine.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const audioT = (page) => page.evaluate(() => { const a = [...document.querySelectorAll('audio')].find((e) => !e.paused) ?? document.querySelector('audio'); return a ? { t: a.currentTime, paused: a.paused } : null; });
const shot = (page, n) => page.screenshot({ animations: 'disabled', path: path.join(dir, n + '.png') });

for (const [name, opts] of Object.entries(VIEWPORTS)) {
  const ctx = await browser.newContext(opts);
  await apiLogin(ctx);
  const page = await ctx.newPage();
  const errs = [];
  watch(page, errs);
  await page.goto(BASE + '/search', { waitUntil: 'networkidle' });
  const box = page.getByRole('searchbox', { name: 'Search' });
  await box.click();
  await box.pressSequentially('lil wayne', { delay: 40 });
  await box.press('Enter');
  for (const g of ['Songs', 'Albums', 'Artists', 'From YouTube']) {
    const ok = await page.getByRole('heading', { name: g, exact: true }).first().waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
    check(results, `${name}: group "${g}" renders`, ok);
  }
  await sleep(1200);
  await shot(page, `${name}-search-results`);

  // Album: scroll results first so restore is meaningful.
  const albumLink = page.locator('a[href^="/album/"]').first();
  await albumLink.scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 350);
  await sleep(600);
  const y0 = await page.evaluate(() => window.scrollY);
  const href = await albumLink.getAttribute('href');
  await albumLink.click();
  await page.waitForURL(/\/album\//, { timeout: 10000 }).catch(() => {});
  const rows = page.getByRole('button', { name: /^Play .* by / });
  await rows.first().waitFor({ timeout: 20000 }).catch(() => {});
  check(results, `${name}: album page shows tracks`, (await rows.count()) > 0, `${href} rows=${await rows.count()}`);
  await sleep(900);
  await shot(page, `${name}-album-top`);
  await page.mouse.wheel(0, 700);
  await sleep(900);
  await shot(page, `${name}-album-scrolled`);
  const compact = await page.evaluate(() => window.scrollY);
  check(results, `${name}: album scrolled`, compact > 300, `scrollY=${compact}`);
  await page.goBack();
  await page.waitForURL(/\/search/, { timeout: 10000 }).catch(() => {});
  await sleep(1200);
  const y1 = await page.evaluate(() => window.scrollY);
  check(results, `${name}: back restores search + scroll`, (await box.inputValue()).length > 0 && y1 > 0, `y0=${y0} y1=${y1} q=${await box.inputValue()}`);
  check(results, `${name}: scroll within 60px`, Math.abs(y1 - y0) < 60, `y0=${y0} y1=${y1}`);
  await shot(page, `${name}-search-restored`);

  // Song click -> audio.
  await page.mouse.click(5, 5);
  const song = page.getByRole('region', { name: 'Songs' }).getByRole('button', { name: /^Play / }).first();
  await song.scrollIntoViewIfNeeded();
  await song.click();
  await page.waitForFunction(() => { const a = document.querySelector('audio'); return a && a.currentTime > 0; }, null, { timeout: 30000 }).catch(() => {});
  const a1 = await audioT(page); await sleep(3000); const a2 = await audioT(page);
  check(results, `${name}: song click plays (currentTime advances)`, a1 && a2 && a2.t - a1.t > 2 && !a2.paused, JSON.stringify({ a1, a2 }));

  // Artist.
  await page.goto(BASE + '/search', { waitUntil: 'networkidle' });
  await box.click(); await box.pressSequentially('lil wayne', { delay: 40 }); await box.press('Enter');
  const artistLink = page.locator('a[href^="/artist/"]').first();
  await artistLink.waitFor({ timeout: 20000 }).catch(() => {});
  await artistLink.click();
  await page.waitForURL(/\/artist\//, { timeout: 10000 }).catch(() => {});
  await page.getByText('Top songs').first().waitFor({ timeout: 20000 }).catch(() => {});
  check(results, `${name}: artist page Top songs`, await page.getByText('Top songs').first().isVisible().catch(() => false));
  check(results, `${name}: artist page Albums`, await page.getByRole('heading', { name: 'Albums' }).first().isVisible().catch(() => false));
  await sleep(1200);
  await shot(page, `${name}-artist`);
  check(results, `${name}: no console errors / failed requests`, errs.length === 0, errs.join(' | '));
  await ctx.close();
}
await browser.close();
finish('catalog', results);
