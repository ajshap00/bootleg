// Unit tests for the home For you mixes in src/features/home/mixes.ts. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Track } from '../src/api/types.ts';
import type { ForYouMix, HomeForYou } from '../src/features/home/api.ts';
import { genreTitle, mixBlurb, mixesOf, mixKind, mixRoute, mixTitle, pickMixPhotos } from '../src/features/home/mixes.ts';

const track = (id: string, artistId: string | null): Track =>
  ({ id, videoId: id, source: 'yt', title: id, originalTitle: id, artist: 'a', artistId, duration: 1, labels: [] }) as unknown as Track;

test('genre titles stay readable', () => {
  assert.equal(genreTitle('r&b'), 'R&B');
  assert.equal(genreTitle('rnb'), 'R&B');
  assert.equal(genreTitle('hip hop'), 'Hip Hop');
  assert.equal(genreTitle('lo-fi'), 'Lo-Fi');
  assert.equal(mixTitle({ genre: 'hip hop' }), 'Hip Hop Mix');
  assert.equal(mixTitle({ genre: null }), 'For You');
});

test('mix kinds name and describe each mix, with an id fallback for answers without kind', () => {
  assert.equal(mixTitle({ id: 'new-for-you', kind: 'new_for_you', genre: null }), 'New for You');
  assert.equal(mixTitle({ id: 'new-for-you', genre: null }), 'New for You');
  assert.equal(mixTitle({ id: 'for-you', genre: null }), 'For You');
  assert.equal(mixKind({ id: 'genre:pop', genre: 'pop' }), 'genre');
  assert.equal(mixKind({ id: 'for-you', genre: null }), 'for_you');
  assert.match(mixBlurb({ id: 'new-for-you', genre: null }), /haven't heard/);
  assert.match(mixBlurb({ id: 'genre:pop', kind: 'genre', genre: 'pop' }), /Songs you love/);
});

test('an old cached answer without mixes becomes one main mix', () => {
  const data = { tracks: [track('t1', 'A')], artists: [], pending: false, updatedAt: null } as HomeForYou;
  const mixes = mixesOf(data);
  assert.equal(mixes.length, 1);
  assert.equal(mixes[0]!.id, 'for-you');
  assert.equal(mixRoute('genre:r&b'), '/mix/genre%3Ar%26b');
});

test('mix photos avoid repeating an artist when another is available', () => {
  const mixes: ForYouMix[] = [
    { id: 'for-you', genre: null, tracks: [track('1', 'A'), track('2', 'B')] },
    { id: 'genre:pop', genre: 'pop', tracks: [track('3', 'A'), track('4', 'C')] },
    { id: 'genre:rock', genre: 'rock', tracks: [track('5', 'A')] },
  ];
  const photos = pickMixPhotos(mixes, { A: 'a.jpg', B: null, C: 'c.jpg' });
  assert.equal(photos.get('for-you'), 'a.jpg');
  assert.equal(photos.get('genre:pop'), 'c.jpg');
  // Only A is on the rock mix: reuse beats no photo.
  assert.equal(photos.get('genre:rock'), 'a.jpg');
  assert.equal(pickMixPhotos(mixes, undefined).size, 0);
});
