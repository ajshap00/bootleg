// Unit tests for picking the playing playlist entry (src/player/playlistEntry.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playlistEntryFor } from '../src/player/playlistEntry.ts';

const entries = [
  { entryId: 1, track: { id: 'x' } },
  { entryId: 2, track: { id: 'y' } },
  { entryId: 3, track: { id: 'x' } },
];

test('the queued copy of a duplicated track is chosen', () => {
  assert.equal(playlistEntryFor(entries, 'x', 3)?.entryId, 3);
});

test('without a queued entry the first copy is chosen', () => {
  assert.equal(playlistEntryFor(entries, 'x', undefined)?.entryId, 1);
});

test('a queued entry that is gone (or belongs to another track) falls back to the first copy', () => {
  assert.equal(playlistEntryFor(entries, 'x', 99)?.entryId, 1);
  assert.equal(playlistEntryFor(entries, 'x', 2)?.entryId, 1);
});
