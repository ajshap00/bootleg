// Unit tests for SwipeRow's release spring (src/ui/spring.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OVERSHOOT_CAP, overshootPx, releaseVelocity, springAtRest, springStep } from '../src/ui/spring.ts';

/** Run the spring at 60fps like SwipeRow does; returns the frames until rest. */
function run(x: number, v: number): number[] {
  const xs: number[] = [];
  for (let i = 0; i < 300; i++) {
    [x, v] = springStep(x, v, 1 / 60);
    if (springAtRest(x, v)) return xs;
    xs.push(x);
  }
  throw new Error('spring did not settle');
}

/** Sign changes outside a 0.3px dead band. */
function crossings(xs: number[]): number {
  let n = 0;
  let sign = 0;
  for (const x of xs) {
    const s = x > 0.3 ? 1 : x < -0.3 ? -1 : 0;
    if (s && sign && s !== sign) n++;
    if (s) sign = s;
  }
  return n;
}

test('a typical release settles in about half a second with one soft overshoot', () => {
  for (const from of [100, 120, 150]) {
    const xs = run(from, 0);
    assert.ok(xs.length / 60 < 0.7, `settled in ${xs.length} frames from ${from}px`);
    const over = -Math.min(...xs);
    assert.ok(over >= 3 && over <= 8, `overshoot ${over.toFixed(2)}px from ${from}px`);
    assert.ok(crossings(xs) <= 1);
  }
});

test('small releases overshoot proportionally less', () => {
  const small = -Math.min(...run(20, 0));
  const big = -Math.min(...run(120, 0));
  assert.ok(small < big / 3);
});

test('an inward flick still lands with at most one crossing and a capped shown overshoot', () => {
  const xs = run(60, releaseVelocity(-1));
  assert.ok(crossings(xs) <= 1);
  for (const x of xs) assert.ok(overshootPx(x) >= -OVERSHOOT_CAP);
  for (const x of run(300, releaseVelocity(-10))) assert.ok(overshootPx(x) >= -OVERSHOOT_CAP);
});

test('a finger still moving outward does not fling the row further out', () => {
  assert.equal(releaseVelocity(2), 0);
  const xs = run(100, releaseVelocity(2));
  assert.ok(xs[0]! < 100);
});

test('overshootPx keeps the reveal side and is continuous at rest', () => {
  assert.equal(overshootPx(40), 40);
  assert.ok(Math.abs(overshootPx(-0.5) + 0.5) < 0.01);
  assert.ok(overshootPx(-1000) >= -OVERSHOOT_CAP);
});
