// Lyrics (Now Playing), command palette + shortcuts (desktop), sleep timer (mobile Now Playing).
// Needs vite DEV server (BASE_URL = vite port, BOOTLEG_API = backend), internet, user alice.
import path from 'node:path';
import { engine, BASE, VIEWPORTS, evidenceDir, watch, check, finish, apiLogin } from '../lib.mjs';

const results = [];
const dir = evidenceDir('listening');
const browser = await engine.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, n) => page.screenshot({ animations: 'disabled', path: path.join(dir, n + '.png') });

for (const [name, opts] of Object.entries(VIEWPORTS)) {
  const mobile = name === 'mobile';
  const ctx = await browser.newContext(opts);
  await apiLogin(ctx);
  const page = await ctx.newPage();
  const errs = [];
  watch(page, errs);
  const api = (p) => ctx.request.get(BASE + p).then((r) => r.json());
  for (const id of await api('/api/library/like-ids')) await ctx.request.delete(BASE + `/api/library/likes/${encodeURIComponent(id)}`);

  // Warm the upstream URL first: a cold /api/stream takes ~15 s here, which races the engine's 15 s stall timer (see player.md gotchas).
  const sr = await api('/api/search?q=' + encodeURIComponent('Frank Ocean Thinkin Bout You'));
  await ctx.request.get(BASE + `/api/stream/${sr.songs[0].videoId}`, { headers: { Range: 'bytes=0-1' }, timeout: 60000 });
  await page.goto(BASE + '/search', { waitUntil: 'networkidle' });
  const box = page.getByRole('searchbox', { name: 'Search' });
  await box.click();
  await box.pressSequentially('Frank Ocean Thinkin Bout You', { delay: 30 });
  await box.press('Enter');
  const song = page.getByRole('region', { name: 'Songs' }).getByRole('button', { name: /^Play / }).first();
  await song.waitFor({ timeout: 25000 });
  const label = (await song.getAttribute('aria-label')) ?? '';
  await song.click();
  await sleep(4000);
  const vid = await page.evaluate(() => window.__bootleg.store.getState().current?.track.videoId);
  check(results, `${name}: song playing`, !!vid, `${label} ${vid}`);

  if (mobile) {
    await page.getByRole('button', { name: /^Open Now Playing/ }).click();
    const np = page.getByRole('dialog', { name: 'Now Playing' });
    await np.waitFor({ timeout: 8000 });
    await np.getByRole('button', { name: 'Lyrics', exact: true }).click();
    const lines = np.getByRole('list', { name: 'Lyrics' }).getByRole('listitem');
    await lines.first().waitFor({ timeout: 20000 }).catch(() => {});
    const n = await lines.count();
    check(results, `mobile: lyrics lines render`, n > 3, `lines=${n}`);
    await sleep(1500);
    await shot(page, 'mobile-lyrics');
    const activeText = () => np.locator('[aria-current="true"]').first().innerText({ timeout: 500 }).catch(() => null);
    const seen = [];
    let t0 = null, t1 = null;
    for (let i = 0; i < 16; i++) {
      const t = await activeText();
      if (t !== null && seen[seen.length - 1] !== t) seen.push(t);
      if (i === 0) t0 = await page.evaluate(() => document.querySelector('audio')?.currentTime);
      await sleep(2500);
    }
    t1 = await page.evaluate(() => document.querySelector('audio')?.currentTime);
    check(results, `mobile: audio advances`, t1 - t0 > 20, `${t0} -> ${t1}`);
    check(results, `mobile: synced active line changes over time`, seen.length >= 2, JSON.stringify(seen));
    await shot(page, 'mobile-lyrics-later');

    // Sleep timer: More -> Sleep timer -> 15 min -> indicator -> cancel.
    await np.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: /^Sleep timer/ }).click();
    await page.getByRole('button', { name: '15 min' }).click();
    await sleep(800);
    const ind = np.getByLabel(/^Sleep timer: /);
    const shown = await ind.first().waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
    check(results, `mobile: sleep indicator shows after 15 min`, shown, shown ? await ind.first().getAttribute('aria-label') : '');
    await shot(page, 'mobile-sleep');
    // Cancel via the sheet.
    await np.getByRole('button', { name: 'More', exact: true }).click().catch(() => {});
    await page.getByRole('button', { name: /^Sleep timer/ }).click().catch(() => {});
    await page.getByRole('button', { name: 'Cancel timer' }).or(page.getByRole('button', { name: /^Cancel/ })).first().click();
    await sleep(600);
    check(results, `mobile: sleep timer cancelled`, (await ind.count()) === 0);
  } else {
    // Palette.
    await page.keyboard.press('Control+k');
    const dlg = page.getByRole('dialog', { name: 'Command palette' });
    await dlg.waitFor({ timeout: 5000 });
    check(results, `desktop: Ctrl+K opens palette`, true);
    const input = dlg.getByRole('combobox');
    await input.pressSequentially('frank ocean', { delay: 40 });
    await dlg.getByRole('option').first().waitFor({ timeout: 15000 }).catch(() => {});
    await sleep(1500);
    await shot(page, 'desktop-palette');
    const opt = await dlg.getByRole('option').first().innerText();
    const curBefore = await page.evaluate(() => window.__bootleg.store.getState().current?.track.videoId);
    await input.press('Enter');
    await sleep(2500);
    check(results, `desktop: Enter on "${opt.replace(/\n/g, ' / ')}" closes palette and acts`, (await dlg.count()) === 0, page.url());
    console.log('track before/after palette Enter', curBefore, await page.evaluate(() => window.__bootleg.store.getState().current?.track.videoId));
    // Cheat sheet.
    await page.keyboard.press('?');
    const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    check(results, `desktop: ? opens cheat sheet`, await sheet.waitFor({ timeout: 4000 }).then(() => true).catch(() => false));
    await shot(page, 'desktop-shortcuts');
    await page.keyboard.press('Escape');
    await sleep(500);
    // L likes current track.
    console.log('current before L', await page.evaluate(() => window.__bootleg.store.getState().current?.track.title), 'url', page.url());
    const cur = await page.evaluate(() => window.__bootleg.store.getState().current?.track.videoId);
    await page.keyboard.press('l');
    await sleep(1200);
    const ids = await api('/api/library/like-ids');
    check(results, `desktop: L likes current track`, ids.includes(cur), `cur=${cur} likes=${JSON.stringify(ids)}`);
  }
  const real = errs.filter((e) => !/favicon|404.*lyrics/.test(e));
  check(results, `${name}: no console/http errors`, real.length === 0, real.slice(0, 4).join(' | '));
  await ctx.close();
}
await browser.close();
finish('listening', results);
