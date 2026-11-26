// Unit tests for new-share detection in src/features/shares/notify.ts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffNewShares, readNotified, shareMessage, writeNotified } from '../src/features/shares/notify.ts';
import type { Share } from '../src/api/types.ts';

const user = (username: string) => ({ id: 1, username }) as Share['from'];
const share = (id: number, seen = false, title = `Song ${id}`): Share =>
  ({ id, from: user('alice'), kind: 'track', track: { title, artist: 'A' }, createdAt: '2026-01-01T00:00:00Z', seen }) as Share;

test('first run announces nothing and records every current id', () => {
  const { fresh, next } = diffNewShares([share(3), share(2, true), share(1)], null);
  assert.deepEqual(fresh, []);
  assert.deepEqual(next, [3, 2, 1]);
});

test('only unseen shares not announced before fire; stored ids follow the inbox', () => {
  const { fresh, next } = diffNewShares([share(5), share(4, true), share(3), share(2)], new Set([3, 2, 1]));
  assert.deepEqual(fresh.map((s) => s.id), [5]);
  assert.deepEqual(next, [5, 4, 3, 2]); // 1 left the inbox, so it is dropped
});

test('message names the sender and the song or playlist', () => {
  assert.equal(shareMessage(share(1, false, 'Hey Jude')), 'alice shared Hey Jude');
  const pl = { ...share(2), kind: 'playlist', track: null, playlist: { name: 'Road trip' } } as Share;
  assert.equal(shareMessage(pl), 'alice shared Road trip');
});

test('stored ids round-trip per user; missing or broken storage reads as first run', () => {
  const store = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  const prev = g.localStorage;
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  try {
    assert.equal(readNotified(7), null);
    writeNotified(7, [3, 2]);
    assert.deepEqual([...(readNotified(7) ?? [])], [3, 2]);
    assert.equal(readNotified(8), null);
    store.set('bootleg.sharesNotified.9', '{oops');
    assert.equal(readNotified(9), null);
  } finally {
    g.localStorage = prev;
  }
});
