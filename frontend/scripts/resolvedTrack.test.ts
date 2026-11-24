// Unit tests for folding a resolved match into a resolve-on-play track (src/player/resolvedTrack.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playedDuration, withResolvedAudio } from '../src/player/resolvedTrack.ts';
import type { Track } from '../src/api/types.ts';

const original: Track = {
  id: 'spotify:abc',
  videoId: 'spotify:abc',
  source: 'spotify',
  title: 'Song',
  originalTitle: 'Song',
  artist: 'Artist',
  album: 'Album',
  duration: 200,
  artworkUrl: '/api/img?u=spotify',
  labels: [],
};
const match: Track = {
  id: 'yt123',
  videoId: 'yt123',
  source: 'ytmusic',
  title: 'Song (Official Audio)',
  originalTitle: 'Song (Official Audio)',
  artist: 'Artist - Topic',
  album: 'Other',
  albumId: 'MPRE1',
  duration: 203,
  artworkUrl: '/api/img?u=yt',
  labels: ['official'],
};

test('keeps the original identity and metadata, plays the match', () => {
  const t = withResolvedAudio(original, match);
  assert.equal(t.id, 'spotify:abc');
  assert.equal(t.title, 'Song');
  assert.equal(t.artist, 'Artist');
  assert.equal(t.album, 'Album');
  assert.equal(t.artworkUrl, '/api/img?u=spotify');
  assert.equal(t.duration, 200);
  assert.deepEqual(t.labels, []);
  assert.equal(t.videoId, 'yt123');
  assert.equal(t.source, 'spotify');
});

test('fills what the original lacks from the match', () => {
  const t = withResolvedAudio({ ...original, duration: 0, artworkUrl: null, album: null }, match);
  assert.equal(t.duration, 203);
  assert.equal(t.artworkUrl, '/api/img?u=yt');
  assert.equal(t.album, 'Other');
  assert.equal(t.albumId, 'MPRE1');
  assert.equal(t.id, 'spotify:abc');
});

test('played length is the match upload, identity unchanged', () => {
  const t = withResolvedAudio(original, match);
  assert.equal(playedDuration(t), 203);
  assert.equal(t.duration, 200);
  assert.equal(t.id, 'spotify:abc');
  assert.equal(playedDuration(original), 200);
  assert.equal(playedDuration(withResolvedAudio(original, { ...match, duration: 0 })), 200);
});
