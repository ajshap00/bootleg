// Player: needs vite DEV server (window.__bootleg). BASE_URL must point at it. Viewports: mobile + desktop.
import path from 'node:path';
import { engine, BASE, VIEWPORTS, evidenceDir, watch, check, finish, apiLogin } from '../lib.mjs';

const results = [];
const dir = evidenceDir('player');
const browser = await engine.launch();
const audioState = (page) =>
  page.evaluate(() => {
    const els = [...document.querySelectorAll('audio')];
    const a = els.find((e) => !e.paused) ?? els[0];
    return a ? { t: a.currentTime, paused: a.paused, n: els.length } : null;
  });
const title = (page) => page.evaluate(() => window.__bootleg.store.getState().current?.track.title);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const [name, opts] of Object.entries(VIEWPORTS)) {
  const ctx = await browser.newContext(opts);
  await apiLogin(ctx);
  const page = await ctx.newPage();
  const errs = [];
  watch(page, errs);
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  check(results, `${name}: dev hook present`, await page.evaluate(() => !!window.__bootleg));
  const songs = await page.evaluate(async () => (await (await fetch('/api/search?q=frank%20ocean%20nights')).json()).songs);
  check(results, `${name}: search returned >=3 songs`, songs.length >= 3, `n=${songs.length}`);
  // User gesture first (WebKit autoplay rules).
  await page.mouse.click(5, 5);
  await page.evaluate((s) => window.__bootleg.play(s.slice(0, 3), 0), songs);
  const t0 = songs[0].title;
  await page.waitForFunction(() => { const a = document.querySelector('audio'); return a && a.currentTime > 0; }, null, { timeout: 30000 }).catch(() => {});
  const a1 = await audioState(page);
  await sleep(3000);
  const a2 = await audioState(page);
  check(results, `${name}: audio currentTime advances >2s and not paused`, a1 && a2 && a2.t - a1.t > 2 && !a2.paused, JSON.stringify({ a1, a2 }));
  const ui = name === 'mobile' ? page.locator('#player-slot') : page.locator('#player-slot');
  check(results, `${name}: player slot shows title`, await ui.getByText(t0, { exact: true }).first().isVisible(), t0);
  check(results, `${name}: slot kind`, (await page.locator('#player-slot').getAttribute('data-slot')) === (name === 'mobile' ? 'mini' : 'bar'));

  if (name === 'mobile') {
    await page.getByRole('button', { name: /^Open Now Playing/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Now Playing' });
    await dlg.waitFor({ timeout: 5000 }).catch(() => {});
    check(results, 'mobile: Now Playing visible after tapping mini player', await dlg.isVisible());
    await sleep(900);
    await page.screenshot({ animations: 'disabled', path: path.join(dir, 'mobile-nowplaying.png') });
    // Seek to duration-3 via the player store (scrubber UI seek is covered by store.seek too).
    const dur = await page.evaluate(() => window.__bootleg.progress.getState().duration);
    check(results, 'mobile: duration known', dur > 10, `dur=${dur}`);
    await page.evaluate((d) => window.__bootleg.store.getState().seek(d - 3), dur);
    await page.waitForFunction((t) => window.__bootleg.store.getState().current?.track.title !== t, t0, { timeout: 25000 }).catch(() => {});
    const t1 = await title(page);
    check(results, 'mobile: after end, current track is songs[1]', t1 === songs[1].title && t1 !== t0, `${t0} -> ${t1}`);
    await dlg.getByText(songs[1].title, { exact: true }).first().waitFor({ timeout: 3000 }).catch(() => {});
    check(results, 'mobile: Now Playing title text updated', await dlg.getByText(songs[1].title, { exact: true }).first().isVisible());
    await page.waitForFunction(() => { const a = [...document.querySelectorAll('audio')].find((e) => !e.paused); return a && a.currentTime > 0.5; }, null, { timeout: 20000 }).catch(() => {});
    const b1 = await audioState(page); await sleep(2500); const b2 = await audioState(page);
    check(results, 'mobile: audio still playing on next track', b1 && b2 && b2.t > b1.t && !b2.paused, JSON.stringify({ b1, b2 }));
    await page.getByRole('button', { name: 'Close Now Playing' }).click();
    await dlg.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    check(results, 'mobile: Now Playing dismissed', (await dlg.count()) === 0);
  } else {
    await page.getByRole('button', { name: 'Queue' }).click();
    const panel = page.getByRole('complementary', { name: /queue/i });
    await panel.waitFor({ timeout: 5000 }).catch(() => {});
    check(results, 'desktop: queue panel open', await panel.isVisible());
    await sleep(800);
    await page.screenshot({ animations: 'disabled', path: path.join(dir, 'desktop-bar-queue.png') });
  }
  check(results, `${name}: no console errors / failed requests`, errs.length === 0, errs.join(' | '));
  await ctx.close();
}
await browser.close();
finish('player', results);
