// Unit tests for src/player/leveling.ts. Run: npm test (node --test, native TS type stripping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEVEL_MAX_DB, LEVEL_MIN_DB, TARGET_OFFSET_DB, dbToLinear, levelGainDb, sliderGain, volumeFactor } from '../src/player/leveling.ts';

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('gain brings the track to the target above YouTube reference', () => {
  assert.equal(TARGET_OFFSET_DB, 5);
  close(levelGainDb(8), -3);
  close(levelGainDb(5), 0);
  close(levelGainDb(2), 3);
});

test('gain is clamped to [-12, +6] dB', () => {
  assert.equal(levelGainDb(20), LEVEL_MIN_DB);
  assert.equal(levelGainDb(-20), LEVEL_MAX_DB);
  assert.equal(LEVEL_MIN_DB, -12);
  assert.equal(LEVEL_MAX_DB, 6);
});

test('unknown loudness leaves the level alone', () => {
  assert.equal(levelGainDb(null), 0);
  assert.equal(levelGainDb(undefined), 0);
  assert.equal(levelGainDb(Number.NaN), 0);
});

test('element volume factor only cuts', () => {
  close(volumeFactor(-6), dbToLinear(-6));
  close(volumeFactor(-6), 0.501187233627272);
  assert.equal(volumeFactor(0), 1);
  assert.equal(volumeFactor(4), 1);
});

test('volume slider follows a loudness curve', () => {
  assert.equal(sliderGain(0), 0);
  assert.equal(sliderGain(1), 1);
  assert.equal(sliderGain(2), 1);
  assert.ok(sliderGain(0.1) < 0.005); // nearly muted is nearly silent
  assert.ok(sliderGain(0.5) > 0.15 && sliderGain(0.5) < 0.2);
});
