// Unit tests for src/features/playlists/filter.ts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Track } from '../src/api/types.ts';
import { matchesTrack, queryWords } from '../src/features/playlists/filter.ts';

const t = (title: string, artist: string, album?: string) => ({ title, artist, album }) as Track;

test('empty query matches everything', () => {
  assert.equal(queryWords('  ').length, 0);
  assert.ok(matchesTrack(t('A', 'B'), []));
});
test('case, accents and punctuation are ignored', () => {
  assert.ok(matchesTrack(t('Dont Stop', 'Beyoncé'), queryWords("DON'T beyonce")));
  assert.ok(matchesTrack(t('Back in Black', 'AC/DC'), queryWords('ac dc')));
});
test('every word must match, across title/artist/album', () => {
  const tr = t('Nights', 'Frank Ocean', 'Blonde');
  assert.ok(matchesTrack(tr, queryWords('frank blonde')));
  assert.ok(!matchesTrack(tr, queryWords('frank thriller')));
});
