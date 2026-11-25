import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plural } from '../src/features/album/format.ts';
import { releaseStamp } from '../src/features/home/releaseStamp.ts';
import { formatAmount } from '../src/features/stats/format.ts';
import { sortItems } from '../src/features/sort/sort.ts';
import { matchesTrack, queryWords, fold } from '../src/features/tracks/filter.ts';
import { parseDescription, parseTime } from '../src/features/mixtape/time.ts';
import { compactPlays } from '../src/features/tracks/plays.ts';

const t = (title: string, duration: number | null, artist = 'A') => ({ id: title, title, artist, album: null, duration }) as never;

test('plural', () => {
  assert.equal(plural(1, 'song'), '1 song');
  assert.equal(plural(0, 'track'), '0 tracks');
  assert.equal(compactPlays(1), '1 play');
});

test('releaseStamp counts local calendar days', () => {
  const early = new Date(2026, 10, 24, 9, 0).getTime();
  assert.equal(releaseStamp('2026-11-24', early), 'Today');
  assert.equal(releaseStamp('2026-11-23', early), 'Yesterday');
  assert.equal(releaseStamp('2026-11-21', early), '3 days ago');
});

test('formatAmount', () => {
  assert.equal(formatAmount(0.2, 'stream'), '0.2 streams');
  assert.equal(formatAmount(1, 'stream'), '1 stream');
  assert.equal(formatAmount(12.4, 'minute'), '12 minutes');
});

test('duration sort sinks 0 and null both ways', () => {
  const items = [t('long', 300), t('zero', 0), t('short', 100), t('nul', null)];
  for (const dir of ['asc', 'desc'] as const) {
    const out = sortItems(items, { key: 'duration', dir }, (x) => x).map((x: { title: string }) => x.title);
    assert.deepEqual(out.slice(2), ['zero', 'nul']);
  }
});

test('fold keeps kana voicing, strips accents, squashes punctuation', () => {
  assert.notEqual(fold('ガ'), fold('カ'));
  assert.equal(fold('Beyoncé'), 'beyonce');
  assert.ok(matchesTrack(t('x', 1, 'AC/DC'), queryWords('acdc')));
  assert.ok(matchesTrack(t('x', 1, 'AC/DC'), queryWords('ac/dc')));
});

test('mixtape time parsing', () => {
  assert.equal(parseTime('1:2'), null);
  assert.equal(parseTime('1:02'), 62);
  const [e] = parseDescription('0:00 - 3:45 Artist - Song A');
  assert.deepEqual(e, { start: 0, artist: 'Artist', title: 'Song A' });
  assert.equal(parseDescription('3:45 Artist - Song')[0]?.artist, 'Artist');
});

test('filter: other scripts keep words whole; squashing never joins fields', () => {
  assert.equal(matchesTrack(t('नमस', 1, 'तारा'), queryWords('नमस्ते')), false);
  assert.equal(matchesTrack(t('ابحرم', 1), queryWords('مَرْحَبًا')), false);
  assert.ok(matchesTrack(t('Tum Hi Ho', 1, 'अरिजीत सिंह'), queryWords('सिंह')));
  assert.equal(matchesTrack(t('Halo', 1, 'Beyoncé'), queryWords('oBey')), false);
});
