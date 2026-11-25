// Autoplay fill (fillAutoplay in src/player/store.ts) racing a queue change. Run: npm test
import './env/player.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Track } from '../src/api/types.ts';

const t = (id: string) => ({ id, videoId: id, title: id, artist: 'x', duration: 200 }) as Track;
const g = globalThis as unknown as { fetch: (url: string) => Promise<Response> };

/** /api/related answers only when released; returns the URLs asked and the release function. */
function slowRelated(ids: string[]) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const calls: string[] = [];
  g.fetch = async (url: string) => {
    calls.push(String(url));
    if (String(url).startsWith('/api/related/A')) await gate;
    const body = String(url).startsWith('/api/related/A') ? ids.map(t) : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, release };
}
const settle = () => new Promise((r) => setTimeout(r, 30));

async function store() {
  const { usePlayerStore } = await import('../src/player/store.ts');
  const s = () => usePlayerStore.getState();
  s().resetSession();
  s().setAutoplay(true);
  return s;
}

test("a late reply for the old queue is not appended to the new one", async () => {
  const s = await store();
  const { release } = slowRelated(['relA1', 'relA2']);
  s().play([t('A')], 0);
  s().next(true); // A ended, nothing left: fetch related to A
  s().play([t('B1'), t('B2'), t('B3')], 0);
  release();
  await settle();
  assert.deepEqual(s().queue.map((i) => i.track.id), ['B1', 'B2', 'B3']);
});

test('a late reply never skips or starts a track the user paused', async () => {
  const s = await store();
  const { release } = slowRelated(['relA1']);
  s().play([t('A')], 0);
  s().next(true);
  s().play([t('B1'), t('B2')], 0);
  s().pause();
  release();
  await settle();
  assert.equal(s().current?.track.id, 'B1');
  assert.equal(s().playing, false);
});

test('the new queue fetches its own related tracks while the old fetch is out', async () => {
  const s = await store();
  const { calls, release } = slowRelated(['relA1']);
  s().play([t('A')], 0);
  s().next(true);
  s().play([t('B')], 0);
  release();
  await settle();
  assert.ok(calls.includes('/api/related/B'), `asked: ${calls.join(', ')}`);
});

test('the reply for the current queue is appended and plays when the queue had ended', async () => {
  const s = await store();
  const { release } = slowRelated(['relA1', 'relA2']);
  s().play([t('A')], 0);
  s().next(true);
  release();
  await settle();
  assert.deepEqual(s().queue.map((i) => i.track.id), ['A', 'relA1', 'relA2']);
  assert.equal(s().current?.track.id, 'relA1');
  assert.equal(s().playing, true);
});
