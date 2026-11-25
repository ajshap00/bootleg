// Unit tests for Connect queue publishing and adoption (src/player/connectQueue.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adoptionFor, afterReconnect, queueKeyOf, sessionOrphaned } from '../src/player/connectQueue.ts';
import type { Track } from '../src/api/types.ts';

const t = (id: string, videoId = id) => ({ id, videoId, title: id }) as Track;

test('the queue key changes when an entry resolves to new audio under the same uid', () => {
  const before = queueKeyOf([{ uid: 'a', track: t('spotify:x') }]);
  const after = queueKeyOf([{ uid: 'a', track: t('spotify:x', 'yt1') }]);
  assert.notEqual(before, after);
  assert.equal(before, queueKeyOf([{ uid: 'a', track: t('spotify:x') }]));
});

test('the queue key changes when an entry swaps its track id', () => {
  assert.notEqual(queueKeyOf([{ uid: 'a', track: t('spotify:x') }]), queueKeyOf([{ uid: 'a', track: t('yt1') }]));
});

test('an aligned queue is adopted whole', () => {
  const queue = [t('a'), t('b'), t('c')];
  assert.deepEqual(adoptionFor({ track: t('b'), queue, queueIds: ['1', '2', '3'], index: 1 }), { tracks: queue, index: 1 });
});

test('a stale copy of the current entry still adopts the whole queue, with the current track', () => {
  const queue = [t('a'), t('spotify:b'), t('c')];
  const current = t('yt-b');
  const r = adoptionFor({ track: current, queue, queueIds: ['1', '2', '3'], index: 1 });
  assert.equal(r.index, 1);
  assert.deepEqual(r.tracks.map((x) => x.id), ['a', 'yt-b', 'c']);
});

test('without entry ids a mismatched queue falls back to the current track alone', () => {
  const r = adoptionFor({ track: t('z'), queue: [t('a'), t('b')], queueIds: [], index: 1 });
  assert.deepEqual(r, { tracks: [t('z')], index: 0 });
});

test('a session whose other device timed out is orphaned for this device', () => {
  const next = { activeDeviceId: null, track: t('a') };
  assert.equal(sessionOrphaned('other', next, 'me'), true);
  // This device held it: its own state is the session, nothing to take.
  assert.equal(sessionOrphaned('me', next, 'me'), false);
  // Already known to be inactive, or never seen: no transition.
  assert.equal(sessionOrphaned(null, next, 'me'), false);
  assert.equal(sessionOrphaned(undefined, next, 'me'), false);
  // Still held, or nothing to take.
  assert.equal(sessionOrphaned('other', { activeDeviceId: 'other', track: t('a') }, 'me'), false);
  assert.equal(sessionOrphaned('other', { activeDeviceId: null, track: null }, 'me'), false);
});

test('a device playing when it reconnects yields to another playing device, else claims', () => {
  assert.equal(afterReconnect(true, 'me', { activeDeviceId: 'other', playing: true }), 'yield');
  assert.equal(afterReconnect(true, 'me', { activeDeviceId: 'other', playing: false }), 'claim');
  assert.equal(afterReconnect(true, 'me', { activeDeviceId: null, playing: false }), 'claim');
  // Still the active device, or not playing here: nothing to settle.
  assert.equal(afterReconnect(true, 'me', { activeDeviceId: 'me', playing: true }), 'none');
  assert.equal(afterReconnect(false, 'me', { activeDeviceId: 'other', playing: true }), 'none');
});
