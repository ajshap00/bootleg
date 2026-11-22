// Library/playlists/settings: alice (admin) likes, creates playlist, reorders, removes+undo, renames, plays;
// bob sees none of it. Needs vite DEV server (BASE_URL = vite port, BOOTLEG_API = backend), internet, users alice (admin) + bob.
// Env: VERIFY_USER/VERIFY_PASS = alice, BOB_USER/BOB_PASS (default bob / bob-pass-123).
import path from 'node:path';
import { engine, BASE, VIEWPORTS, evidenceDir, watch, check, finish, apiLogin } from '../lib.mjs';

const results = [];
const dir = evidenceDir('library');
const browser = await engine.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, n) => page.screenshot({ animations: 'disabled', path: path.join(dir, n + '.png') });
const BOB = { username: process.env.BOB_USER ?? 'bob', password: process.env.BOB_PASS ?? 'bob-pass-123' };

for (const [name, opts] of Object.entries(VIEWPORTS)) {
  const mobile = name === 'mobile';
  const ctx = await browser.newContext(opts);
  await apiLogin(ctx);
  const page = await ctx.newPage();
  const errs = [];
  watch(page, errs);
  const api = (p) => ctx.request.get(BASE + p).then((r) => r.json());
  const songs = () => page.getByRole('region', { name: 'Songs' }).getByRole('button', { name: /^Play / });
  let pendingRelease = null;
  const release = async () => { if (pendingRelease) { await pendingRelease().catch(() => {}); pendingRelease = null; } };
  const rowMenu = async (loc) => {
    if (mobile) {
      const b = await loc.boundingBox();
      const pt = [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }];
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt });
      await sleep(700);
      // Releasing the finger over the freshly opened sheet closes it under CDP (see features/library.md); keep it down, release after the click.
      pendingRelease = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }).then(() => cdp.detach());
    } else await loc.click({ button: 'right' });
  };

  // Clean slate so the journey is re-runnable per viewport.
  for (const id of await api('/api/library/like-ids')) await ctx.request.delete(BASE + `/api/library/likes/${encodeURIComponent(id)}`);
  for (const p of await api('/api/playlists')) await ctx.request.delete(BASE + `/api/playlists/${p.id}`);

  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await sleep(800);
  if (mobile) await shot(page, `${name}-home`);

  // Search + like from context menu.
  await page.goto(BASE + '/search', { waitUntil: 'networkidle' });
  const box = page.getByRole('searchbox', { name: 'Search' });
  await box.click();
  await box.pressSequentially('frank ocean', { delay: 30 });
  await box.press('Enter');
  await songs().first().waitFor({ timeout: 20000 });
  const names = [];
  for (let i = 0; i < 3; i++) names.push(await songs().nth(i).getAttribute('aria-label'));
  await rowMenu(songs().first());
  await page.getByRole('menuitem', { name: 'Like', exact: true }).first().click();
  await release();
  await sleep(1200);
  const likedApi = await api('/api/library/likes');
  check(results, `${name}: like persisted server-side`, likedApi.length === 1, `${likedApi.length} liked`);
  await page.goto(BASE + '/library/liked', { waitUntil: 'networkidle' });
  await sleep(600);
  check(results, `${name}: liked page shows song`, (await page.getByRole('button', { name: /^Play / }).count()) >= 1);
  await page.reload({ waitUntil: 'networkidle' });
  await sleep(600);
  check(results, `${name}: liked survives reload`, (await page.getByRole('button', { name: /^Play / }).count()) >= 1);

  // Create playlist, add 3 songs via picker.
  await page.goto(BASE + '/search', { waitUntil: 'networkidle' });
  await box.click();
  await box.pressSequentially('frank ocean', { delay: 30 });
  await box.press('Enter');
  await songs().first().waitFor({ timeout: 20000 });
  for (let i = 0; i < 3; i++) {
    await rowMenu(songs().nth(i));
    await page.getByRole('menuitem', { name: 'Add to Playlist…' }).click();
    const dlg = page.getByRole('dialog', { name: 'Add to playlist' });
    await dlg.waitFor();
    if (i === 0) {
      await dlg.getByText('New playlist').click();
      await page.getByRole('textbox', { name: /name/i }).fill('Verify Mix');
      if (mobile) await shot(page, `${name}-picker-create`);
      await page.getByRole('button', { name: 'Create' }).click();
    } else {
      if (i === 1 && mobile) await shot(page, `${name}-picker-sheet`);
      if (i === 1 && !mobile) await shot(page, `${name}-picker-sheet`);
      await dlg.getByText('Verify Mix').click();
    }
    await dlg.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    await release();
    await sleep(700);
  }
  const pls = await api('/api/playlists');
  const pl = pls.find((p) => p.name === 'Verify Mix');
  check(results, `${name}: playlist created`, !!pl, JSON.stringify(pls).slice(0, 100));
  if (!pl) continue;
  await page.goto(BASE + `/playlist/${pl.id}`, { waitUntil: 'networkidle' });
  await sleep(800);
  const order = async () => (await api(`/api/playlists/${pl.id}`)).entries.map((e) => e.track.title);
  const o0 = await order();
  check(results, `${name}: 3 tracks in playlist`, o0.length === 3, o0.join(' | '));
  await shot(page, `${name}-playlist`);

  // Reorder via Edit mode drag handle.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await sleep(500);
  const h = page.getByRole('button', { name: /^Reorder / });
  const a = await h.nth(2).boundingBox();
  const b = await h.nth(0).boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y - 20, { steps: 5 });
  await page.mouse.move(b.x + b.width / 2, b.y - 10, { steps: 15 });
  await page.mouse.up();
  await sleep(1500);
  await page.getByRole('button', { name: 'Done' }).click();
  const o1 = await order();
  check(results, `${name}: reorder persisted server-side`, o1.join() !== o0.join() && o1[0] === o0[2], o1.join(' | '));
  await page.reload({ waitUntil: 'networkidle' });
  await sleep(800);
  const shown = (await page.getByRole('button', { name: /^Play .* by / }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label'))));
  check(results, `${name}: reload shows new order`, shown.length >= 3 && shown[0].includes(o1[0]), shown.join(' | '));

  // Remove via menu + Undo.
  const first = page.getByRole('button', { name: /^Play .* by / }).first();
  await rowMenu(first);
  await page.getByRole('menuitem', { name: 'Remove from Playlist' }).click();
  await release();
  await sleep(800);
  check(results, `${name}: removed`, (await order()).length === 2);
  await shot(page, `${name}-removed-toast`);
  await page.getByRole('button', { name: 'Undo' }).click();
  await sleep(1500);
  const o2 = await order();
  check(results, `${name}: undo restores`, o2.length === 3, o2.join(' | '));

  // Rename.
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const nm = page.getByRole('textbox', { name: /name/i });
  await nm.fill('Verify Renamed');
  await nm.press('Enter');
  await sleep(1200);
  check(results, `${name}: rename persisted`, (await api(`/api/playlists/${pl.id}`)).name === 'Verify Renamed');

  // Play from playlist.
  await page.getByRole('button', { name: 'Play', exact: true }).first().click();
  const at = () => page.evaluate(() => { const a = [...document.querySelectorAll('audio')].find((e) => !e.paused); return a ? a.currentTime : -1; });
  let t0 = -1;
  for (let i = 0; i < 20 && t0 <= 0; i++) { await sleep(1000); t0 = await at(); }
  await sleep(3000);
  const t1 = await at();
  check(results, `${name}: playlist audio advances`, t0 > 0 && t1 > t0, `t0=${t0} t1=${t1}`);

  await page.goto(BASE + '/library', { waitUntil: 'networkidle' });
  await sleep(1000);
  await shot(page, `${name}-library`);
  await page.goto(BASE + '/settings', { waitUntil: 'networkidle' });
  await sleep(1000);
  await shot(page, `${name}-settings`);
  check(results, `${name}: alice admin section visible`, await page.getByText('Users', { exact: true }).first().isVisible().catch(() => false));
  check(results, `${name}: users list shows bob`, await page.getByText('bob', { exact: true }).first().isVisible().catch(() => false));
  const hard = errs.filter((e) => !/\/api\/artist\/.* | 502/.test(e) && !/502 \(Bad Gateway\)/.test(e) && !/http 502 .*\/api\/artist\//.test(e)); // upstream YT artist prefetch 502s are flaky, ignored
  check(results, `${name}: no console/http errors`, hard.length === 0, hard.slice(0, 3).join(' ; '));

  // bob
  const ctx2 = await browser.newContext(opts);
  const lr = await ctx2.request.post(BASE + '/api/auth/login', { data: BOB });
  check(results, `${name}: bob login`, lr.ok());
  const p2 = await ctx2.newPage();
  await p2.goto(BASE + '/library/liked', { waitUntil: 'networkidle' });
  await sleep(800);
  check(results, `${name}: bob liked empty`, (await p2.getByRole('button', { name: /^Play / }).count()) === 0);
  await shot(p2, `${name}-bob-liked-empty`);
  const bp = await (await ctx2.request.get(BASE + '/api/playlists')).json();
  check(results, `${name}: bob playlists empty`, bp.length === 0, JSON.stringify(bp));
  const forb = await ctx2.request.get(BASE + `/api/playlists/${pl.id}`);
  check(results, `${name}: bob GET alice playlist 403/404`, [403, 404].includes(forb.status()), `status ${forb.status()}`);
  await p2.goto(BASE + '/settings', { waitUntil: 'networkidle' });
  await sleep(800);
  check(results, `${name}: bob admin section hidden`, !(await p2.getByText('Users', { exact: true }).first().isVisible().catch(() => false)));
  await shot(p2, `${name}-bob-settings`);
  await ctx2.close();
  await ctx.close();
}
await browser.close();
finish('library', results);
