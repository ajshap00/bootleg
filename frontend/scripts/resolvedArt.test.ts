// Unit tests for showing a resolved match's artwork in cached lists (src/player/resolvedArt.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withArtwork } from '../src/player/resolvedArt.ts';

test('fills only the matching track without artwork, and keeps untouched data by reference', () => {
  const kept = { id: 'spotify:b', artworkUrl: null };
  const data = [
    { rank: 1, track: { id: 'spotify:a', artworkUrl: null } },
    { rank: 2, track: kept },
    { rank: 3, track: { id: 'spotify:a2', artworkUrl: '/api/img?u=own' } },
  ];
  const out = withArtwork(data, 'spotify:a', '/api/img?u=new');
  assert.equal(out[0].track.artworkUrl, '/api/img?u=new');
  assert.equal(out[1], data[1]);
  assert.equal(data[0].track.artworkUrl, null); // not mutated
  const own = { entries: [{ track: { id: 'spotify:a', artworkUrl: '/api/img?u=mine' } }] };
  assert.equal(withArtwork(own, 'spotify:a', '/api/img?u=new'), own);
});
