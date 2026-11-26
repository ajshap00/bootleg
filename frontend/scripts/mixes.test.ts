// Unit tests for the home For you mixes in src/features/home/mixes.ts. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Track } from '../src/api/types.ts';
import type { ForYouMix, HomeForYou } from '../src/features/home/api.ts';
import {
  GENRE_COLORS,
  KIND_COLOR,
  genreTitle,
  mixBlurb,
  mixColor,
  mixesOf,
  mixKind,
  mixRoute,
  mixShortBlurb,
  mixTitle,
  mixUpdatedAt,
  pickMixPhotos,
  updatedLabel,
} from '../src/features/home/mixes.ts';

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
  assert.equal(mixBlurb({ id: 'genre:pop', kind: 'genre', genre: 'pop' }), 'Pop you love, plus new finds');
});

test('the newer mix kinds come from their ids when kind is missing', () => {
  assert.equal(mixKind({ id: 'on-repeat', genre: null }), 'on_repeat');
  assert.equal(mixKind({ id: 'release-radar', genre: null }), 'release_radar');
  assert.equal(mixKind({ id: 'repeat-rewind', genre: null }), 'repeat_rewind');
  assert.equal(mixKind({ id: 'new-for-you', genre: null }), 'new_for_you');
  assert.equal(mixKind({ id: 'whatever', kind: 'on_repeat', genre: null }), 'on_repeat');
});

test('each mix kind has its title and blurb', () => {
  const cases: [string, string, string][] = [
    ['for-you', 'For You', 'Your favorites mixed with new picks'],
    ['new-for-you', 'New for You', "Songs you haven't heard yet · Updated Monday"],
    ['on-repeat', 'On Repeat', "Songs you can't stop playing"],
    ['release-radar', 'Release Radar', 'New music from artists you listen to · Updated Friday'],
    ['repeat-rewind', 'Repeat Rewind', 'Songs you used to love'],
  ];
  for (const [id, title, blurb] of cases) {
    assert.equal(mixTitle({ id, genre: null }), title);
    assert.equal(mixBlurb({ id, genre: null }), blurb);
  }
  assert.equal(mixTitle({ id: 'genre:r&b', genre: 'r&b' }), 'R&B Mix');
  assert.equal(mixBlurb({ id: 'genre:r&b', genre: 'r&b' }), 'R&B you love, plus new finds');
  // Cards drop the schedule note.
  assert.equal(mixShortBlurb({ id: 'release-radar', genre: null }), 'New music from artists you listen to');
  assert.equal(mixShortBlurb({ id: 'on-repeat', genre: null }), "Songs you can't stop playing");
});

test('cover colors: fixed per kind, stable per genre, from the genre palette', () => {
  assert.equal(mixColor({ id: 'on-repeat', genre: null }), KIND_COLOR.on_repeat);
  assert.equal(mixColor({ id: 'for-you', genre: null }), KIND_COLOR.for_you);
  const kinds = Object.values(KIND_COLOR);
  assert.equal(new Set(kinds).size, kinds.length);
  const genres = ['pop', 'rock', 'hip hop', 'jazz', 'r&b', 'indie', 'electronic', 'country'];
  for (const g of genres) {
    const c = mixColor({ id: `genre:${g}`, genre: g });
    assert.ok(GENRE_COLORS.includes(c));
    assert.equal(mixColor({ id: `genre:${g}`, genre: ` ${g.toUpperCase()} ` }), c);
  }
  // Not all one color.
  assert.ok(new Set(genres.map((g) => mixColor({ genre: g }))).size > 1);
});

test('updatedAt is read in either spelling', () => {
  assert.equal(mixUpdatedAt({ updatedAt: '2026-11-23T10:00:00Z' }), '2026-11-23T10:00:00Z');
  assert.equal(mixUpdatedAt({ updated_at: '2026-11-23T10:00:00Z' }), '2026-11-23T10:00:00Z');
  assert.equal(mixUpdatedAt({}), null);
});

test('updated labels read relative to today', () => {
  // Thursday 26 Nov 2026, local time.
  const now = new Date(2026, 10, 26, 15, 0);
  const at = (d: number, h = 9, m = 10) => new Date(2026, m, d, h).toISOString();
  assert.equal(updatedLabel(at(26, 1), now), 'Updated today');
  assert.equal(updatedLabel(at(25, 23), now), 'Updated yesterday');
  assert.equal(updatedLabel(at(23), now), 'Updated Monday');
  assert.equal(updatedLabel(at(20), now), 'Updated Friday');
  assert.equal(updatedLabel(at(19), now), 'Updated Nov 19');
  assert.equal(updatedLabel(new Date(2025, 11, 30).toISOString(), now), 'Updated Dec 30, 2025');
  assert.equal(updatedLabel(null, now), null);
  assert.equal(updatedLabel('not a date', now), null);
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
