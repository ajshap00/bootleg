// Unit tests for listened-seconds accounting and the stream rule (src/player/listen.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ListenClock, isContinuation, parseSavedPlay, replacedReason, streamThreshold } from '../src/player/listen.ts';

/** Play from media time `from` for `secs` seconds of wall time, ticking every 250 ms; returns the wall end. */
function play(c: ListenClock, from: number, secs: number, wall: number): number {
  for (let i = 0; i <= secs * 4; i++) c.tick(from + i / 4, wall + i * 250, true);
  return wall + secs * 4 * 250;
}

test('counts media time while playing', () => {
  const c = new ListenClock(0, 0);
  play(c, 0, 10, 0);
  assert.ok(Math.abs(c.seconds - 10) < 1e-9);
});

test('paused time adds nothing, and a seek while paused is not counted', () => {
  const c = new ListenClock(0, 0);
  let wall = play(c, 0, 5, 0);
  c.tick(5, wall, false); // paused
  wall += 120_000; // two minutes later the user drags to 1:00, still paused
  c.tick(60, wall, false);
  const before = c.seconds;
  play(c, 60, 5, wall + 1000);
  assert.ok(Math.abs(c.seconds - before - 5) < 1e-9); // resuming at 1:00 only sets the baseline
  assert.ok(Math.abs(c.seconds - 10) < 1e-9);
});

test('a seek while playing is not counted, forward or back', () => {
  const c = new ListenClock(0, 0);
  let wall = play(c, 0, 5, 0);
  c.tick(90, wall + 250, true); // jumped ahead 85 s in a quarter second
  c.tick(2, wall + 500, true); // and back
  const before = c.seconds;
  wall = play(c, 2, 3, wall + 750);
  assert.ok(Math.abs(c.seconds - before - 3) < 0.26);
  assert.ok(c.seconds < 9);
});

test('a long gap while playing (timeupdates throttled in the background) still counts', () => {
  const c = new ListenClock(0, 0);
  const wall = play(c, 0, 2, 0);
  c.tick(2 + 20, wall + 20_000, true); // 20 s of audio in 20 s of wall time, one report
  assert.ok(Math.abs(c.seconds - 22) < 1e-9);
});

test('stream threshold: 30 s, or half of a track under a minute', () => {
  assert.equal(streamThreshold(200), 30);
  assert.equal(streamThreshold(40), 20);
  assert.equal(streamThreshold(0), 30);
});

test('replaced soon after being heard is a skip; paused and left is stopped', () => {
  const c = new ListenClock(0, 0);
  const wall = play(c, 0, 5, 0);
  assert.equal(replacedReason(c, wall + 2_000), 'skipped');
  assert.equal(replacedReason(c, wall + 3_600_000), 'stopped');
  assert.equal(replacedReason(new ListenClock(0, 0), 1_000), 'stopped'); // never heard
});

test('listening that begins past the threshold continues an earlier play', () => {
  const fresh = new ListenClock(0, 0);
  play(fresh, 0, 40, 0);
  assert.equal(isContinuation(fresh, 0, 200), false);
  const restored = new ListenClock(0, 0);
  restored.tick(95, 500, false); // restored to 1:35, paused
  play(restored, 95, 10, 5_000);
  assert.equal(isContinuation(restored, 0, 200), true);
  const seekedLater = new ListenClock(0, 0);
  const wall = play(seekedLater, 0, 5, 0);
  seekedLater.tick(120, wall + 250, true); // the user drags ahead after listening
  play(seekedLater, 120, 5, wall + 500);
  assert.equal(isContinuation(seekedLater, 0, 200), false);
});

test('a saved play is continued only by its own queue item', () => {
  const saved = { uid: 'u1', playId: 'abc123', seconds: 42.5, posted: true };
  assert.deepEqual(parseSavedPlay(saved, 'u1'), saved);
  assert.equal(parseSavedPlay(saved, 'u2'), null); // another track: a new play
  assert.equal(parseSavedPlay({ ...saved, playId: 'a b' }, 'u1'), null);
  assert.equal(parseSavedPlay({ ...saved, seconds: 'x' }, 'u1'), null);
  assert.equal(parseSavedPlay(null, 'u1'), null);
});
