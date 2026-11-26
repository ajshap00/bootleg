// Unit tests for SwipeRow's gesture math (src/ui/swipeMath.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_ACTION_MAX,
  RUBBER_CAP,
  armDistance,
  follow,
  isArmed,
  lockDirection,
  releaseSide,
  returnVelocity,
} from '../src/ui/swipeMath.ts';
import type { Side } from '../src/ui/swipeMath.ts';

const both = () => true;
const onlyRight = (s: Side) => s === 'right';

test('arm distance is 36% of the row, at most 140px', () => {
  assert.equal(armDistance(200), 72);
  assert.equal(armDistance(375), 135);
  assert.equal(armDistance(1000), 140);
});

test('direction lock waits for the slop, then needs a clear horizontal move with an action', () => {
  assert.equal(lockDirection(5, 3, both), 'pending');
  assert.equal(lockDirection(12, 2, both), 'horizontal');
  assert.equal(lockDirection(-12, 2, both), 'horizontal');
  assert.equal(lockDirection(10, 9, both), 'vertical'); // too diagonal
  assert.equal(lockDirection(2, 12, both), 'vertical');
  assert.equal(lockDirection(-12, 2, onlyRight), 'vertical'); // no left action
  assert.equal(lockDirection(12, 2, onlyRight), 'horizontal');
});

test('follow is 1:1 up to the arm distance, then rubber-banded and soft-capped', () => {
  const arm = 100;
  assert.equal(follow(0, arm, both), 0);
  assert.equal(follow(60, arm, both), 60);
  assert.equal(follow(-100, arm, both), -100);
  const past = follow(150, arm, both);
  assert.ok(past > 100 && past < 100 + 50 * 0.3 + 0.01, `rubber band ${past}`);
  assert.ok(follow(5000, arm, both) <= arm + RUBBER_CAP);
  assert.ok(follow(5000, arm, both) > follow(300, arm, both));
});

test('towards a side with no action the row barely moves', () => {
  assert.ok(Math.abs(follow(-20, 100, onlyRight)) < 6);
  assert.ok(Math.abs(follow(-2000, 100, onlyRight)) <= NO_ACTION_MAX);
  assert.ok(follow(-2000, 100, onlyRight) < 0);
});

test('armed only at the arm distance on a side with an action', () => {
  assert.equal(isArmed(99, 100, both), false);
  assert.equal(isArmed(100, 100, both), true);
  assert.equal(isArmed(-120, 100, both), true);
  assert.equal(isArmed(-120, 100, onlyRight), false);
  assert.equal(isArmed(0, 100, both), false);
});

test('release commits when armed, or on an outward flick with enough travel', () => {
  const arm = 100;
  assert.equal(releaseSide(100, 0, arm, both), 'right');
  assert.equal(releaseSide(-110, 0.2, arm, both), 'left');
  assert.equal(releaseSide(60, 0, arm, both), null);
  assert.equal(releaseSide(40, 0.8, arm, both), 'right'); // flick
  assert.equal(releaseSide(-40, -0.8, arm, both), 'left');
  assert.equal(releaseSide(20, 0.8, arm, both), null); // too little travel
  assert.equal(releaseSide(40, -0.8, arm, both), null); // moving back in
  assert.equal(releaseSide(-110, -1, arm, onlyRight), null); // no action there
});

/** Runs the spring-back motion uses (stiffness 380, damping 32, mass 1); returns [overshoot px, settle ms]. */
function springBack(x0: number, v0: number): [number, number] {
  const k = 380;
  const c = 32;
  const h = 1 / 2000;
  let x = x0;
  let v = v0;
  let over = 0;
  let settled = 0;
  for (let t = 0; t < 3; t += h) {
    v += (-k * x - c * v) * h;
    x += v * h;
    if (Math.sign(x) === -Math.sign(x0)) over = Math.max(over, Math.abs(x));
    if (Math.abs(x) > 0.5 || Math.abs(v) > 10) settled = t;
  }
  return [over, settled * 1000];
}

test('spring back overshoots rest by at most 6px and settles in about 400ms', () => {
  for (const x of [5, 20, 60, 100, 140, 180]) {
    for (const v of [-6000, -2000, -800, 0, 800, 2000, 6000]) {
      for (const s of [1, -1]) {
        const [over, ms] = springBack(s * x, returnVelocity(s * x, s * v));
        assert.ok(over <= 6, `x=${s * x} v=${s * v}: overshoot ${over.toFixed(2)}`);
        assert.ok(ms < 700, `x=${s * x} v=${s * v}: settles in ${ms.toFixed(0)}ms`);
      }
    }
  }
});
