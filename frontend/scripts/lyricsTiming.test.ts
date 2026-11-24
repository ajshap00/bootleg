// Unit tests for synced-lyrics timing (src/features/lyrics/timing.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeIndex,
  clampLatency,
  DELAY_KEY,
  DELAY_LIMIT,
  formatDelay,
  LYRIC_LEAD_S,
  lyricTime,
  readDelay,
  seekPositionFor,
  stepDelay,
  writeDelay,
} from '../src/features/lyrics/timing.ts';

const lines = [
  { t: 10, text: 'one' },
  { t: 14, text: 'two' },
  { t: 18, text: 'three' },
];

test('a line lights up LYRIC_LEAD_S before its timestamp', () => {
  assert.equal(activeIndex(lines, lyricTime(9.7, 0, 0)), -1);
  assert.equal(activeIndex(lines, lyricTime(10 - LYRIC_LEAD_S, 0, 0)), 0);
  assert.equal(activeIndex(lines, lyricTime(13.8, 0, 0)), 1);
  assert.equal(activeIndex(lines, lyricTime(100, 0, 0)), 2);
  assert.equal(activeIndex([], 5), -1);
});

test('output latency holds lines back; a positive delay shows them later', () => {
  assert.equal(activeIndex(lines, lyricTime(9.8, 0, 0)), 0);
  assert.equal(activeIndex(lines, lyricTime(9.8, 0.2, 0)), -1); // audio not at the speaker yet
  assert.equal(activeIndex(lines, lyricTime(9.8, 0, 0.5)), -1); // nudged later
  assert.equal(activeIndex(lines, lyricTime(9.0, 0, -1)), 0); // nudged earlier
});

test('tapping a line seeks so that line is active and heard from its start', () => {
  for (const [latency, delay] of [[0, 0], [0.3, 0], [0, 1.5], [0.2, -0.75]]) {
    const pos = seekPositionFor(14, latency, delay);
    assert.equal(activeIndex(lines, lyricTime(pos, latency, delay)), 1);
    const heard = pos - latency - delay; // line time reaching the speaker right after the seek
    assert.ok(heard <= 14 + 1e-9, 'first word not skipped');
    assert.ok(heard >= 14 - LYRIC_LEAD_S - 1e-9, 'no more than the lead early');
  }
  // Latency within the lead: seek straight to the line.
  assert.equal(seekPositionFor(14, 0.2, 0), 14);
  assert.ok(Math.abs(seekPositionFor(14, 0.4, 0) - (14 + 0.4 - LYRIC_LEAD_S)) < 1e-9);
  assert.equal(seekPositionFor(0.2, 0, -1), 0);
});

test('latency reports outside 0..0.5 s are not trusted', () => {
  assert.equal(clampLatency(0.12), 0.12);
  assert.equal(clampLatency(-1), 0);
  assert.equal(clampLatency(3), 0); // bogus: ignored, not capped
  assert.equal(clampLatency(0.5), 0.5);
  assert.equal(clampLatency(NaN), 0);
});

test('nudge steps snap to 0.25 s, stay bounded and format with a sign', () => {
  assert.equal(stepDelay(0, 1), 0.25);
  assert.equal(stepDelay(0.25, -1), 0);
  assert.ok(Object.is(stepDelay(0.25, -1), 0));
  assert.equal(stepDelay(0.1, 1), 0.25);
  assert.equal(stepDelay(10, 1), 10);
  assert.equal(stepDelay(-10, -1), -10);
  assert.equal(formatDelay(0), '');
  assert.equal(formatDelay(0.5), '+0.5s');
  assert.equal(formatDelay(-1.25), '−1.25s');
});

function memoryStore(initial?: string) {
  const data = new Map<string, string>(initial ? [[DELAY_KEY, initial]] : []);
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

test('delays persist per track, clear at zero and survive bad storage', () => {
  const store = memoryStore();
  writeDelay(store, 'abc', 0.5);
  writeDelay(store, 'mix@120', -0.25);
  assert.equal(readDelay(store, 'abc'), 0.5);
  assert.equal(readDelay(store, 'mix@120'), -0.25);
  assert.equal(readDelay(store, 'other'), 0);
  writeDelay(store, 'abc', 0);
  assert.deepEqual(JSON.parse(store.data.get(DELAY_KEY) ?? ''), { 'mix@120': -0.25 });
  assert.equal(readDelay(memoryStore('not json'), 'abc'), 0);
  assert.equal(readDelay(memoryStore('[1,2]'), '0'), 0);
  assert.equal(readDelay(memoryStore('{"abc":"x"}'), 'abc'), 0);
  const full = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  assert.doesNotThrow(() => writeDelay(full, 'abc', 1));
});

test('only the most recent DELAY_LIMIT tracks are kept', () => {
  const store = memoryStore();
  for (let i = 0; i <= DELAY_LIMIT; i++) writeDelay(store, `t${i}`, 0.25);
  assert.equal(readDelay(store, 't0'), 0);
  assert.equal(readDelay(store, `t${DELAY_LIMIT}`), 0.25);
  assert.equal(Object.keys(JSON.parse(store.data.get(DELAY_KEY) ?? '')).length, DELAY_LIMIT);
});
