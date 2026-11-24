// Unit tests for play-count formatting (src/features/tracks/plays.ts) and the retry backoff of
// still-loading shelves (src/api/pending.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactPlays, fullPlays } from '../src/features/tracks/plays.ts';
import { notePending, pendingRetryDelay, pendingRun } from '../src/api/pending.ts';

test('compact play counts use K/M/B with at most one decimal', () => {
  assert.equal(compactPlays(1_234_567_890), '1.2B plays');
  assert.equal(compactPlays(345_000_000), '345M plays');
  assert.equal(compactPlays(12_345), '12.3K plays');
  assert.equal(compactPlays(999), '999 plays');
  assert.equal(compactPlays(1_050_000), '1.1M plays');
});

test('unknown or zero play counts are hidden, never "0 plays"', () => {
  assert.equal(compactPlays(0), null);
  assert.equal(compactPlays(undefined), null);
  assert.equal(compactPlays(null), null);
  assert.equal(fullPlays(0), null);
});

test('full play counts are grouped', () => {
  assert.equal(fullPlays(1_234_567_890), '1.2B');
  assert.equal(fullPlays(9_876), '9,876');
});

test('still-loading shelves are asked again with backoff, then given up', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => pendingRetryDelay(true, n)), [2000, 4000, 8000, 16000, 30000, 30000]);
  assert.equal(pendingRetryDelay(false, 1), false);
  assert.equal(pendingRetryDelay(undefined, 1), false);
  assert.equal(pendingRetryDelay(true, 15), false);
});

test('the retry budget counts still-loading answers since the last complete one', () => {
  assert.equal(pendingRun('k'), 0);
  for (let i = 0; i < 20; i += 1) notePending('k', false); // an often-visited, complete shelf
  assert.equal(notePending('k', true), 1);
  assert.equal(pendingRetryDelay(true, pendingRun('k')), 2000);
  assert.equal(notePending('k', true), 2);
  assert.equal(notePending('k', false), 0);
  assert.equal(pendingRetryDelay(true, 7, 6), false);
});
