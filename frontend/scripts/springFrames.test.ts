// Unit tests for the compositor spring keyframes (src/design/springFrames.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { springFrames } from '../src/design/springFrames.ts';

test('a snap-back settles at the target in about 350-450 ms without crossing it', () => {
  const { frames, duration } = springFrames(120, 0, 0);
  assert.equal(frames.at(-1), 0);
  assert.ok(frames.every((f) => f >= 0), 'never overshoots past the rest position');
  assert.ok(duration >= 300 && duration <= 500, `duration ${duration}`);
});

test('release velocity carries in: a downward fling keeps moving down first', () => {
  const { frames } = springFrames(100, 0, 1500);
  assert.ok(frames[1]! > frames[0]!, 'first step follows the finger');
  assert.equal(frames.at(-1), 0);
});

test('a hard upward fling is clamped at the rest position', () => {
  const { frames } = springFrames(60, 0, -4000, { min: 0 });
  assert.ok(frames.every((f) => f >= 0));
  assert.equal(frames.at(-1), 0);
});

test('a dismiss aimed past the edge stops once it is off screen', () => {
  const { frames, duration } = springFrames(150, 844 + 16, 0, { max: 844 });
  assert.equal(frames.at(-1), 844);
  assert.ok(frames.every((f) => f <= 844));
  assert.ok(duration < 400, `duration ${duration}`);
});
