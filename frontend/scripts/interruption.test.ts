// Unit tests for the interruption rules in src/player/interruption.ts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_RESUME_WINDOW_MS,
  CONTEXT_RETRIES,
  contextAction,
  isDeadSource,
  isInterruption,
  isStalledAfterResume,
  reconcile,
  shouldAutoResume,
  stallAction,
} from '../src/player/interruption.ts';

test('a pause the engine caused (user, headset, lock screen) is never an interruption', () => {
  assert.equal(isInterruption({ expected: true, audioSessionState: 'interrupted', hidden: true }), false);
});

test('with the audio session API, only its interrupted state counts', () => {
  assert.equal(isInterruption({ expected: false, audioSessionState: 'interrupted', hidden: false }), true);
  assert.equal(isInterruption({ expected: false, audioSessionState: 'active', hidden: true }), false);
});

test('without the API, an outside pause never counts (a lost route, e.g. CarPlay unplugged while locked)', () => {
  assert.equal(isInterruption({ expected: false, audioSessionState: undefined, hidden: true }), false);
  assert.equal(isInterruption({ expected: false, audioSessionState: undefined, hidden: false }), false);
  assert.equal(isInterruption({ expected: false, audioSessionState: 'inactive', hidden: true }), false);
});

test('stall watchdog: reload once in place, then give up', () => {
  assert.equal(stallAction(true, false, true), 'ok');
  assert.equal(stallAction(true, true, false), 'ok');
  assert.equal(stallAction(false, false, true), 'reload');
  assert.equal(stallAction(false, false, false), 'wait');
  assert.equal(stallAction(false, true, true), 'fail');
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

const play = { storePlaying: false, elementPlaying: false, busy: false, holdPaused: false };

test('reconcile: store and element agree, or the engine is mid-change: nothing to do', () => {
  assert.equal(reconcile(play), 'none');
  assert.equal(reconcile({ ...play, storePlaying: true, elementPlaying: true }), 'none');
  assert.equal(reconcile({ ...play, elementPlaying: true, busy: true }), 'none');
  assert.equal(reconcile({ ...play, storePlaying: true, busy: true }), 'none');
});

test('reconcile: the OS started the element (WebKit resume after a call): the store shows playing', () => {
  assert.equal(reconcile({ ...play, elementPlaying: true }), 'adopt-playing');
});

test('reconcile: after a lost output route, a start the OS makes is stopped, never adopted', () => {
  assert.equal(reconcile({ ...play, elementPlaying: true, holdPaused: true }), 'stop');
});

test('reconcile: a pause whose event was lost: the store shows paused (it never starts playback)', () => {
  assert.equal(reconcile({ ...play, storePlaying: true }), 'adopt-paused');
  assert.equal(reconcile({ ...play, storePlaying: true, holdPaused: true }), 'adopt-paused');
});

test('EQ context: resume a few times while an element plays into a context that is not running, then give up', () => {
  assert.equal(contextAction('running', true, 0), 'ok');
  assert.equal(contextAction(null, true, 0), 'ok');
  assert.equal(contextAction('closed', true, 0), 'ok');
  // Nothing plays: a suspended context is fine (the pause suspends it on purpose).
  assert.equal(contextAction('suspended', false, 9), 'ok');
  for (const state of ['suspended', 'interrupted']) {
    assert.equal(contextAction(state, true, 0), 'resume');
    assert.equal(contextAction(state, true, CONTEXT_RETRIES - 1), 'resume');
    assert.equal(contextAction(state, true, CONTEXT_RETRIES), 'give-up');
  }
});
