// Mixtape: search -> From YouTube mixtape -> tracklist -> play track 2 (seek to segment) -> next (same src) -> edit title -> reload shows "Edited".
// Needs vite DEV server (BASE_URL = vite port, BOOTLEG_API = backend), internet, user alice. Internet required.
import path from 'node:path';
import { engine, BASE, VIEWPORTS, evidenceDir, watch, check, finish, apiLogin } from '../lib.mjs';

const results = [];
const dir = evidenceDir('mixtape');
const browser = await engine.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, n) => page.screenshot({ animations: 'disabled', path: path.join(dir, n + '.png') });
const audio = (page) => page.evaluate(() => { const all = [...document.querySelectorAll('audio')]; const a = all.find((e) => !e.paused) ?? all[0]; return a ? { t: a.currentTime, paused: a.paused, src: a.src.split('?')[0], n: all.length, all: all.map((e) => [e.paused, Math.round(e.currentTime), e.src.slice(-30)]) } : null; });
const FALLBACK = process.env.MIXTAPE_ID ?? 'RFAWoVoz8FY';
const DIRECT = !!process.env.MIXTAPE_ID; // skip search, open /mixtape/<id> directly

for (const [name, opts] of Object.entries(VIEWPORTS)) {
  const ctx = await browser.newContext(opts);
  await apiLogin(ctx);
  const page = await ctx.newPage();
  const errs = [];
  watch(page, errs);
  // Reset any earlier manual edit so the journey is re-runnable.
  await ctx.request.delete(BASE + `/api/mixtape/${FALLBACK}`).catch(() => {});
  await page.goto(BASE + '/search', { waitUntil: 'networkidle' });
  const box = page.getByRole('searchbox', { name: 'Search' });
  await box.click();
  await box.pressSequentially('dedication 2 full mixtape', { delay: 30 });
  await box.press('Enter');
  const open = page.getByRole('button', { name: /as mixtape$/ }).first();
  const found = !DIRECT && await open.waitFor({ timeout: 25000 }).then(() => true).catch(() => false);
  check(results, `${name}: search shows "Open as mixtape"`, found);
  let via = 'search button';
  const rows = page.getByRole('button', { name: /^Play .* by / });
  if (found) {
    await open.scrollIntoViewIfNeeded();
    await open.click();
    await page.waitForURL(/\/mixtape\//, { timeout: 10000 }).catch(() => {});
    await rows.first().waitFor({ timeout: 25000 }).catch(() => {});
  }
  if ((await rows.count()) < 2) {
    via = `navigated /mixtape/${FALLBACK} (first candidate had no tracks)`;
    await page.goto(BASE + `/mixtape/${FALLBACK}`, { waitUntil: 'networkidle' });
    await rows.first().waitFor({ timeout: 25000 }).catch(() => {});
  }
  await sleep(1000);
  const n = await rows.count();
  check(results, `${name}: tracklist >= 2 tracks`, n >= 2, `${page.url()} rows=${n} via ${via}`);
  await shot(page, `${name}-mixtape`);

  // Play track 2.
  const id = page.url().split('/mixtape/')[1].split(/[?#]/)[0];
  const mt = await ctx.request.get(BASE + `/api/mixtape/${id}`).then((r) => r.json());
  const t2 = mt.tracks[1], t3 = mt.tracks[2];
  const start2 = Number(t2.id.split('@')[1]);
  await rows.nth(1).click();
  await sleep(6000);
  const a1 = await audio(page);
  check(results, `${name}: track 2 audio near segment start`, a1 && !a1.paused && a1.t >= start2 - 1 && a1.t < start2 + 25, `t=${a1?.t} start=${start2} ${JSON.stringify(a1?.all)}`);
  const bodyText = async () => (await page.locator('body').innerText());
  check(results, `${name}: UI shows track 2 title`, (await bodyText()).includes(t2.title), t2.title);
  // Next.
  const next = page.getByRole('button', { name: 'Next', exact: true }).locator('visible=true').first();
  await next.click();
  await sleep(3500);
  const a2 = await audio(page);
  check(results, `${name}: next -> track 3, same audio src`, a2 && a1 && a2.src === a1.src && a2.t >= Number(t3.id.split('@')[1]) - 1, `src same=${a2?.src === a1?.src} t=${a2?.t} start3=${t3.id} ${JSON.stringify(a2?.all)}`);
  check(results, `${name}: UI shows track 3 title`, (await bodyText()).includes(t3.title), t3.title);

  // Edit title.
  const newTitle = `Edited Title ${name}`;
  await page.getByRole('button', { name: 'Edit tracklist' }).first().click();
  const inp = page.getByLabel('Title, track 1', { exact: true });
  await inp.waitFor({ timeout: 8000 });
  await inp.fill(newTitle);
  await shot(page, `${name}-editor`);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('dialog', { name: 'Edit tracklist' }).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
  await page.reload({ waitUntil: 'networkidle' });
  await rows.first().waitFor({ timeout: 20000 }).catch(() => {});
  const txt = await bodyText();
  check(results, `${name}: reload shows edited title`, txt.includes(newTitle));
  check(results, `${name}: source badge "Edited"`, /Edited/.test(txt));
  await shot(page, `${name}-mixtape-edited`);
  await ctx.request.delete(BASE + `/api/mixtape/${id}`);
  const real = errs.filter((e) => !/favicon/.test(e));
  check(results, `${name}: no console/http errors`, real.length === 0, real.slice(0, 4).join(' | '));
  await ctx.close();
}
await browser.close();
finish('mixtape', results);
