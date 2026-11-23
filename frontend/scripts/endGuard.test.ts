// Unit tests for the player's end guard (src/player/endGuard.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveDuration, pastEnd } from '../src/player/endGuard.ts';

test('media duration is shown when it agrees with the metadata', () => {
  assert.equal(effectiveDuration(262, 261.46), 261.46);
  assert.equal(effectiveDuration(200, 207), 207); // a slightly longer matched upload
  assert.equal(effectiveDuration(200, 230), 230); // a resolve match up to 30 s longer
});

test('an overstated media duration falls back to the metadata', () => {
  assert.equal(effectiveDuration(99, 600), 99);
  assert.equal(effectiveDuration(20, 98.96), 20);
});

test('unknown values: metadata alone, media alone, or nothing', () => {
  assert.equal(effectiveDuration(99, NaN), 99);
  assert.equal(effectiveDuration(99, Infinity), 99);
  assert.equal(effectiveDuration(0, 180), 180);
  assert.equal(effectiveDuration(0, NaN), 0);
});

test('an inflated duration ends 3 s past the metadata end', () => {
  assert.equal(pastEnd(101.9, 99, 600, 0), false);
  assert.equal(pastEnd(102.1, 99, 600, 0), true);
});

test('a song is never cut early: trusted media runs to its own end', () => {
  assert.equal(pastEnd(205, 200, 207, 0), false); // past the metadata, within the media
  assert.equal(pastEnd(209.9, 200, 207, 0), false);
  assert.equal(pastEnd(210.1, 200, 207, 0), true);
  assert.equal(pastEnd(150, 200, 190, 10_000), false); // stalled mid-song is not an end
});

test('media shorter than the metadata still ends after the metadata end', () => {
  assert.equal(pastEnd(197, 200, 195, 0), false);
  assert.equal(pastEnd(203.1, 200, 195, 0), true);
});

test('stuck at the end without progress counts as ended', () => {
  assert.equal(pastEnd(98.5, 99, 98.96, 3_000), false);
  assert.equal(pastEnd(98.5, 99, 98.96, 4_000), true);
  assert.equal(pastEnd(98.5, 99, NaN, 4_000), true);
});

test('no known length: never guessed', () => {
  assert.equal(pastEnd(5000, 0, NaN, 60_000), false);
  assert.equal(pastEnd(5000, 0, Infinity, 60_000), false);
});
