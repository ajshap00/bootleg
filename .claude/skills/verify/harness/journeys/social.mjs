// Shares (alice -> bob), imports (YouTube playlist URL, Spotify Exportify CSV), stats page.
// Needs vite DEV server (BASE_URL = vite port, BOOTLEG_API = backend), internet, users alice (admin, VERIFY_USER) + bob.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { engine, BASE, VIEWPORTS, evidenceDir, watch, check, finish, apiLogin } from '../lib.mjs';

const results = [];
const dir = evidenceDir('social');
const browser = await engine.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, n) => page.screenshot({ animations: 'disabled', path: path.join(dir, n + '.png') });
const BOB = { username: process.env.BOB_USER ?? 'bob', password: process.env.BOB_PASS ?? 'bob-pass-123' };
const csv = path.join(os.tmpdir(), 'bootleg-verify-spotify.csv');
fs.writeFileSync(csv, [
  'Track URI,Track Name,Artist Name(s),Album Name,Album Artist Name(s),Release Date,Duration (ms),Popularity,Added By,Added At',
  'spotify:track:aaa,Thinkin Bout You,Frank Ocean,channel ORANGE,Frank Ocean,2012-07-10,200000,80,u,2020-01-01T00:00:00Z',
  'spotify:track:bbb,Nights,Frank Ocean,Blonde,Frank Ocean,2016-08-20,307000,80,u,2020-01-01T00:00:00Z',
  'spotify:track:ccc,Pyramids,Frank Ocean,channel ORANGE,Frank Ocean,2012-07-10,592000,70,u,2020-01-01T00:00:00Z',
].join('\n'));

for (const [name, opts] of Object.entries(VIEWPORTS)) {
  const mobile = name === 'mobile';
  const ctx = await browser.newContext(opts);
  await apiLogin(ctx);
  const page = await ctx.newPage();
  const errs = [];
  watch(page, errs);
  const api = (p) => ctx.request.get(BASE + p).then((r) => r.json());
  for (const p of await api('/api/playlists')) await ctx.request.delete(BASE + `/api/playlists/${p.id}`);

  // ---- Stats: play a track >= 32 s so history records it. Warm the upstream first (cold stream ~15 s).
  const sr = await api('/api/search?q=' + encodeURIComponent('frank ocean nights'));
  await ctx.request.get(BASE + `/api/stream/${sr.songs[0].videoId}`, { headers: { Range: 'bytes=0-1' }, timeout: 60000 });
  await page.goto(BASE + '/search', { waitUntil: 'networkidle' });
  const box = page.getByRole('searchbox', { name: 'Search' });
  await box.click();
  await box.pressSequentially('frank ocean nights', { delay: 30 });
  await box.press('Enter');
  const song = page.getByRole('region', { name: 'Songs' }).getByRole('button', { name: /^Play / }).first();
  await song.waitFor({ timeout: 25000 });
  await song.click();
  await sleep(36000);
  await page.getByRole('button', { name: 'Pause', exact: true }).locator('visible=true').first().click().catch(() => {});
  await page.goto(BASE + '/stats', { waitUntil: 'networkidle' });
  await sleep(2000);
  const statsText = await page.locator('main').innerText().catch(() => page.locator('body').innerText());
  check(results, `${name}: stats shows listening time + plays`, /Listening time/.test(statsText) && /Plays/.test(statsText) && !/Nothing to show yet/.test(statsText), statsText.replace(/\s+/g, ' ').slice(0, 160));
  await shot(page, `${name}-stats`);
  for (const r of ['7 days', '30 days']) { /* range pills: best effort */ void r; }

  // ---- Import: YouTube playlist URL.
  await page.goto(BASE + '/import', { waitUntil: 'networkidle' });
  const pl = sr.playlists?.[0]?.playlistId ?? (await api('/api/search?q=' + encodeURIComponent('frank ocean playlist'))).playlists[0].playlistId;
  const link = page.getByLabel('Playlist link');
  await link.fill(`https://music.youtube.com/playlist?list=${pl}`);
  await shot(page, `${name}-import`);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.waitForURL(/\/playlist\/\d+/, { timeout: 90000 }).catch(() => {});
  const pls = await api('/api/playlists');
  check(results, `${name}: YouTube import creates playlist and opens it`, /\/playlist\/\d+/.test(page.url()) && pls.length >= 1, `${page.url()} playlists=${pls.map((p) => p.name + ':' + p.trackCount).join(',')}`);

  // ---- Import: Spotify CSV.
  await page.goto(BASE + '/import', { waitUntil: 'networkidle' });
  await page.locator('input[type=file]').setInputFiles(csv);
  const accept = page.getByRole('button', { name: 'Accept all high-confidence' });
  const reviewed = await accept.waitFor({ timeout: 120000 }).then(() => true).catch(() => false);
  check(results, `${name}: Spotify CSV opens review screen`, reviewed);
  await sleep(1000);
  await shot(page, `${name}-spotify-review`);
  if (reviewed) {
    if (await accept.isEnabled()) await accept.click();
    await sleep(600);
    const create = page.getByRole('button', { name: /^Create playlist \(/ });
    check(results, `${name}: review has accepted rows`, await create.isEnabled(), await create.innerText());
    await create.click();
    await page.waitForURL(/\/playlist\/\d+/, { timeout: 30000 }).catch(() => {});
    const after = await api('/api/playlists');
    check(results, `${name}: Spotify review creates playlist`, /\/playlist\/\d+/.test(page.url()) && after.length >= 2, `${page.url()} ${after.map((p) => p.name + ':' + p.trackCount).join(',')}`);
  }

  // ---- Share (desktop): alice shares the first search song with bob.
  if (!mobile) {
    await page.goto(BASE + '/search?q=' + encodeURIComponent('frank ocean pyramids'), { waitUntil: 'networkidle' });
    const row = page.getByRole('region', { name: 'Songs' }).getByRole('button', { name: /^Play / }).first();
    await row.waitFor({ timeout: 25000 });
    const rowLabel = await row.getAttribute('aria-label');
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Share/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Share' });
    await dlg.waitFor({ timeout: 5000 });
    await dlg.getByRole('radio', { name: /bob/i }).click();
    await dlg.getByLabel('Message').fill('verify share');
    await shot(page, 'desktop-share-sheet');
    await dlg.getByRole('button', { name: 'Send' }).click();
    await sleep(1500);
    const bctx = await browser.newContext(VIEWPORTS.mobile);
    const lr = await bctx.request.post(BASE + '/api/auth/login', { data: BOB });
    check(results, `bob logs in`, lr.ok());
    const bpage = await bctx.newPage();
    watch(bpage, errs);
    await bpage.goto(BASE + '/', { waitUntil: 'networkidle' });
    const shelf = bpage.getByRole('region', { name: 'Shared with you' });
    const onHome = await shelf.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check(results, `bob sees Home "Shared with you" teaser`, onHome, rowLabel ?? '');
    await shot(bpage, 'mobile-bob-home-shared');
    await bpage.goto(BASE + '/shares', { waitUntil: 'networkidle' });
    await sleep(1200);
    const inbox = await bpage.locator('main').innerText();
    check(results, `bob inbox lists the share`, /alice/i.test(inbox) && /verify share/.test(inbox), inbox.replace(/\s+/g, ' ').slice(0, 140));
    await shot(bpage, 'mobile-bob-inbox');
    await bctx.close();
  }
  const real = errs.filter((e) => !/favicon/.test(e));
  check(results, `${name}: no console/http errors`, real.length === 0, real.slice(0, 4).join(' | '));
  await ctx.close();
}
await browser.close();
finish('social', results);
