// Unit tests for the album suggestion grouping in Edit Details (src/features/tracks/albumOptions.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupOptions, normAlbum } from '../src/features/tracks/albumOptions.ts';
import type { Option } from '../src/features/tracks/albumOptions.ts';

const o = (title: string, source: Option['source'], match: number): Option =>
  ({ albumId: `${source}:${title}`, title, artist: 'Lil Wayne', kind: 'album', source, match });

test('groups follow their best match, then source order, with flat start indexes', () => {
  const groups = groupOptions([
    o('Tha Carter V', 'artist', 0),
    o('Tha Carter V Leaks', 'custom', 1),
    o('Tha Carter IV', 'artist', 1),
    o('Carter Vibes', 'library', 3),
    o('Tha Carter V (Search)', 'search', 5),
  ]);
  assert.deepEqual(groups.map((g) => [g.source, g.start, g.items.length]), [
    ['artist', 0, 2], ['custom', 2, 1], ['library', 3, 1], ['search', 4, 1],
  ]);
});

test('equal best matches put custom albums first', () => {
  const groups = groupOptions([o('Leaks', 'library', 1), o('Leaks 2', 'custom', 1)]);
  assert.deepEqual(groups.map((g) => g.source), ['custom', 'library']);
});

test('names compare without case, accents or punctuation', () => {
  assert.equal(normAlbum('Tha Carter V'), normAlbum('tha  cartér v.'));
  assert.notEqual(normAlbum('Tha Carter V'), normAlbum('Tha Carter V Leaks'));
});
