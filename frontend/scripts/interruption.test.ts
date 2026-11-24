// Unit tests for the interruption rules in src/player/interruption.ts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTO_RESUME_WINDOW_MS, isDeadSource, isInterruption, isStalledAfterResume, shouldAutoResume } from '../src/player/interruption.ts';

test('a pause the engine caused (user, headset, lock screen) is never an interruption', () => {
  assert.equal(isInterruption({ expected: true, audioSessionState: 'interrupted', hidden: true }), false);
});

test('with the audio session API, only its interrupted state counts', () => {
  assert.equal(isInterruption({ expected: false, audioSessionState: 'interrupted', hidden: false }), true);
  assert.equal(isInterruption({ expected: false, audioSessionState: 'active', hidden: true }), false);
});

test('without the API, only a pause while hidden counts', () => {
  assert.equal(isInterruption({ expected: false, audioSessionState: undefined, hidden: true }), true);
  assert.equal(isInterruption({ expected: false, audioSessionState: undefined, hidden: false }), false);
});

test('auto-resume only within the window after an interruption', () => {
  assert.equal(shouldAutoResume(null, 1000), false);
  assert.equal(shouldAutoResume(0, AUTO_RESUME_WINDOW_MS), true);
  assert.equal(shouldAutoResume(0, AUTO_RESUME_WINDOW_MS + 1), false);
});

test('reload a dead source, or one stalled 3 s after play', () => {
  const ok = { hasError: false, readyState: 4, networkState: 1 };
  assert.equal(isDeadSource({ ...ok, hasError: true }), true);
  assert.equal(isDeadSource({ ...ok, networkState: 3 }), true);
  assert.equal(isDeadSource(ok), false);
  const starved = { hasError: false, readyState: 1, networkState: 2 };
  assert.equal(isStalledAfterResume(starved, false, 3000), true);
  assert.equal(isStalledAfterResume(starved, true, 3000), false);
  assert.equal(isStalledAfterResume(starved, false, 1000), false);
  assert.equal(isStalledAfterResume(ok, false, 9000), false);
});
