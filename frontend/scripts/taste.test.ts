// Unit tests for the personal (taste) ranking in src/features/search/rank.ts. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AlbumSummary, ArtistSummary, PersonalHit, SearchResults, TasteProfile, Track } from '../src/api/types.ts';
import {
  PROTECTED_ROWS,
  artistAffinity,
  byAffinity,
  combineBonus,
  mergeBelowShown,
  pickTop,
  rankSongs,
  tasteBonus,
  upstreamBonus,
  withPersonal,
} from '../src/features/search/rank.ts';
import type { Origin, TopTaste } from '../src/features/search/rank.ts';

let n = 0;
function t(title: string, artist: string, extra: Partial<Track> = {}): Track {
  n += 1;
  const id = extra.id ?? `t${n}`;
  return { id, videoId: id, source: 'ytmusic', title, originalTitle: title, artist, duration: 200 + n, labels: [], ...extra };
}
const song = (track: Track) => ({ track, origin: 'ytm-song' as Origin });
const hit = (track: Track, plays: number, extra: Partial<PersonalHit> = {}): PersonalHit => ({ track, plays, liked: false, origin: 'library', ...extra });

const taste: TasteProfile = {
  artists: [
    { name: 'Kanye West', artistId: 'UCkanye', weight: 1 },
    { name: 'J. Cole', artistId: 'UCcole', weight: 0.9 },
    { name: 'Lil Wayne', artistId: null, weight: 0.6 },
    { name: 'Tyler, The Creator', artistId: null, weight: 0.5 },
    { name: 'Keyshia Cole', artistId: null, weight: 0.4 },
    { name: 'A$AP Rocky', artistId: null, weight: 0.35 },
    { name: 'Earth, Wind & Fire', artistId: null, weight: 0.3 },
    { name: 'Deep Cut', artistId: null, weight: 0.05 },
  ],
  genres: [
    { name: 'hip hop', weight: 0.6 },
    { name: 'rap', weight: 0.5 },
    { name: 'r&b', weight: 0.4 },
  ],
  updatedAt: '2026-11-25T00:00:00Z',
};

// ------------------------------------------------------------------ "love"

const zoe = t('Love', 'Zoe');
const gods = t('Love', "God's Property");
const loveMeNot = t('Love Me Not', 'J. Cole');
const loveYourz = t('Love Yourz', 'J. Cole');
const keyshia = t('Love', 'Keyshia Cole');
const wayne = t('Love Me', 'Lil Wayne, Drake & Future');
const slowed = t('Love Yourz (Slowed + Reverb)', 'J. Cole', { source: 'youtube', duration: loveYourz.duration + 30 });
const loveItems = [song(zoe), song(gods), song(loveMeNot), song(loveYourz), song(keyshia), song(wayne), { track: slowed, origin: 'youtube' as Origin }];
// The user's own copies: a played YouTube upload of "Love Me Not" (another id) and the catalog "Love Yourz".
const playedLoveMeNot = t('Love Me Not', 'J. Cole', { source: 'youtube', duration: loveMeNot.duration + 2 });
const loveHits = [hit(playedLoveMeNot, 143), hit(loveYourz, 125)];

function rankPersonal(query: string, items: { track: Track; origin: Origin }[], hits: PersonalHit[], artistGenres?: Record<string, string[]>) {
  const all = withPersonal(items, hits);
  const tb = tasteBonus(query, all, { taste, hits, artistGenres });
  return { ranked: rankSongs(query, all, undefined, combineBonus(undefined, tb)), tb };
}

test('"love": the user\'s songs rank above Zoe and God\'s Property', () => {
  const { ranked } = rankPersonal('love', loveItems, loveHits);
  const at = (tr: Track) => ranked.findIndex((h) => h.track.title === tr.title && h.track.artist === tr.artist);
  const strangers = Math.min(at(zoe), at(gods));
  for (const mine of [loveMeNot, loveYourz, keyshia, wayne]) assert.ok(at(mine) >= 0 && at(mine) < strangers, `${mine.artist} - ${mine.title}`);
  // Without taste the exact titles win, as today.
  const plain = rankSongs('love', loveItems);
  assert.equal(plain[0]?.track.title, 'Love');
});

test('"love" with Spotify-first order (strangers first): the played J. Cole songs still lead', () => {
  const order = [zoe, gods, keyshia, wayne, loveMeNot, loveYourz];
  const data: SearchResults = { query: 'love', top: null, songs: order, albums: [], artists: [], playlists: [], youtube: [], spotify: true };
  const all = withPersonal(order.map(song), loveHits);
  const tb = tasteBonus('love', all, { taste, hits: loveHits });
  const ranked = rankSongs('love', all, undefined, combineBonus(upstreamBonus(data), tb));
  const at = (id: string) => ranked.findIndex((h) => h.key === id);
  for (const id of [loveMeNot.id, loveYourz.id]) assert.ok(at(id) < at(zoe.id) && at(id) < at(gods.id));
  // Known gap (reported): Spotify's +10/+5 for its first two rows puts Lil Wayne's "Love Me" under both strangers here.
});

test('a played YouTube copy merges with the catalog song (one row, catalog copy shown)', () => {
  const { ranked } = rankPersonal('love', loveItems, loveHits);
  const rows = ranked.filter((h) => h.track.title === 'Love Me Not');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.key, loveMeNot.id);
});

test('"love zoe": the named artist still comes first', () => {
  const { ranked } = rankPersonal('love zoe', loveItems, loveHits);
  assert.equal(ranked[0]?.key, zoe.id);
});

test('a slowed + reverb copy by a top artist stays below the clean song', () => {
  const { ranked } = rankPersonal('love', loveItems, loveHits);
  const clean = ranked.findIndex((h) => h.key === loveYourz.id);
  const junk = ranked.findIndex((h) => h.key === slowed.id);
  assert.ok(clean >= 0 && junk > clean);
  assert.ok((ranked[junk]?.score ?? 0) < (ranked.find((h) => h.key === gods.id)?.score ?? 0), 'junk sinks below strangers too');
});

test('taste bonus is capped and well under the junk penalty', () => {
  const { tb } = rankPersonal('love', loveItems, [hit(playedLoveMeNot, 10_000, { liked: true })]);
  for (const v of tb.values()) assert.ok(v <= 30);
});

// ------------------------------------------------------------------ "awesome"

const popAwesome = t('Awesome', 'Pop Star', { duration: 150 });
const rapAwesome = t('Awesome', 'Lil Unknown', { duration: 260 });
const kanyeAwesome = t('Awesome', 'Kanye West', {
  source: 'youtube',
  originalTitle: 'Kanye West - Awesome (Unreleased)',
  duration: 330,
  views: 400_000,
});
const genres = { 'Pop Star': ['pop', 'dance pop'], 'Lil Unknown': ['Hip-Hop', 'rap'] };
const awesomeHits = [hit(kanyeAwesome, 0, { origin: 'unreleased' })];

test('"awesome": the unreleased Kanye song and a hip-hop song outrank a pop one', () => {
  const { ranked } = rankPersonal('awesome', [song(popAwesome), song(rapAwesome)], awesomeHits, genres);
  const at = (id: string) => ranked.findIndex((h) => h.key === id);
  assert.equal(ranked[0]?.key, kanyeAwesome.id);
  assert.ok(at(rapAwesome.id) < at(popAwesome.id));
  // Without the profile the pop song (catalog prior) beats the unknown rapper: genre is what moved it.
  const plainOrder = rankSongs('awesome', [song(popAwesome), song(rapAwesome)]).map((h) => h.key);
  assert.equal(plainOrder[0], popAwesome.id);
});

// ------------------------------------------------------------------ no profile: unchanged

test('no taste and no hits: identical order and scores to plain rankSongs', () => {
  for (const q of ['love', 'love zoe', 'awesome']) {
    const items = [...loveItems, song(popAwesome), song(rapAwesome)];
    const upstream = new Map([[zoe.id, 5]]);
    for (const input of [{}, { taste: null }, { taste: { artists: [], genres: [], updatedAt: '' } }, { hits: [] }]) {
      const tb = tasteBonus(q, items, input);
      assert.equal(tb.size, 0);
      assert.equal(combineBonus(upstream, tb), upstream);
      assert.deepEqual(rankSongs(q, items, undefined, combineBonus(upstream, tb)), rankSongs(q, items, undefined, upstream));
      assert.deepEqual(rankSongs(q, withPersonal(items, []), undefined, combineBonus(undefined, tb)), rankSongs(q, items));
    }
  }
});

// ------------------------------------------------------------------ names

test('awkward artist names match their taste entries, and only them', () => {
  assert.equal(artistAffinity(taste, 'Tyler, The Creator'), 0.5);
  assert.equal(artistAffinity(taste, 'Tyler, The Creator & Kali Uchis'), 0.5);
  assert.equal(artistAffinity(taste, 'Kali Uchis feat. Tyler, The Creator'), 0.5);
  assert.equal(artistAffinity(taste, 'Earth, Wind & Fire'), 0.3);
  assert.equal(artistAffinity(taste, 'Earth Wind and Fire'), 0.3);
  assert.equal(artistAffinity(taste, 'A$AP Rocky'), 0.35);
  assert.equal(artistAffinity(taste, 'A$AP Rocky, Skepta'), 0.35);
  assert.equal(artistAffinity(taste, 'J. Cole - Topic'), 0.9);
  assert.equal(artistAffinity(taste, 'Ye', 'UCkanye'), 1);
  assert.equal(artistAffinity(taste, 'Lil Wayne, Drake & Future'), 0.6);
  // Parts of a name are not the name.
  assert.equal(artistAffinity(taste, 'Tyler Childers'), 0);
  assert.equal(artistAffinity(taste, 'Cole Swindell'), 0);
  assert.equal(artistAffinity(taste, 'Wind'), 0);
  assert.equal(artistAffinity(null, 'Kanye West'), 0);
});

// ------------------------------------------------------------------ top card (E)

const awesomeCity: ArtistSummary = { browseId: 'UCacc', name: 'Awesome City Club' };
const kanye: ArtistSummary = { browseId: 'UCkanye', name: 'Kanye West' };
const base: SearchResults = { query: 'awesome', top: null, songs: [], albums: [], artists: [], playlists: [], youtube: [] };
const topTaste = (bonus: ReadonlyMap<string, number>): TopTaste => ({ affinity: (a) => artistAffinity(taste, a.name, a.browseId), bonus });

test('top card: a song the user plays takes the card from an unplayed artist', () => {
  const { ranked, tb } = rankPersonal('awesome', [song(popAwesome), song(rapAwesome)], awesomeHits, genres);
  const data = { ...base, top: { type: 'artist' as const, artist: awesomeCity } };
  const pick = pickTop('awesome', data, ranked, [], topTaste(tb));
  assert.equal(pick?.kind, 'song');
  assert.equal(pick?.kind === 'song' ? pick.hit.key : '', kanyeAwesome.id);
  // Unchanged: no taste, an artist the user plays, the query is the artist's name, or a weak song bonus.
  assert.equal(pickTop('awesome', data, ranked)?.kind, 'result');
  assert.equal(pickTop('awesome', { ...data, top: { type: 'artist', artist: kanye } }, ranked, [], topTaste(tb))?.kind, 'result');
  assert.equal(pickTop('Awesome City Club', { ...data, query: 'Awesome City Club' }, ranked, [], topTaste(tb))?.kind, 'result');
  assert.equal(pickTop('awesome', data, ranked, [], topTaste(new Map([[kanyeAwesome.id, 9.9]])))?.kind, 'result');
});

// ------------------------------------------------------------------ albums / artists (D)

test('albums and artists: entries by artists the user plays move ahead, order kept otherwise', () => {
  const al = (title: string, artist: string): AlbumSummary => ({ browseId: title, title, artist, kind: 'album' });
  const albums = [al('A', 'Zoe'), al('B', 'J. Cole'), al('C', "God's Property"), al('D', 'Keyshia Cole'), al('E', 'Deep Cut'), al('F', 'Kanye West')];
  const sorted = byAffinity(albums, (a) => artistAffinity(taste, a.artist));
  assert.deepEqual(sorted.map((a) => a.title), ['B', 'D', 'F', 'A', 'C', 'E']);
  const artists: ArtistSummary[] = [{ browseId: 'x1', name: 'Zoe' }, { browseId: 'UCkanye', name: 'Ye' }, { browseId: 'x3', name: 'Love' }];
  assert.deepEqual(byAffinity(artists, (a) => artistAffinity(taste, a.name, a.browseId)).map((a) => a.name), ['Ye', 'Zoe', 'Love']);
  // Nothing to move: the same array back (no profile, or already in place).
  assert.equal(byAffinity(albums, (a) => artistAffinity(null, a.artist)), albums);
  const inPlace = [al('B', 'J. Cole'), al('A', 'Zoe')];
  assert.equal(byAffinity(inPlace, (a) => artistAffinity(taste, a.artist)), inPlace);
});

// ------------------------------------------------------------------ freeze and late arrivals (C)

test('late personal and unreleased rows merge below the protected rows; painted rows keep their places', () => {
  // The early (YT Music) view: 12 catalog songs, ranked with the taste bonus the first render had.
  const early = [
    ...Array.from({ length: 12 }, (_, i) => song(t(`Love ${['Song', 'Story', 'Letter', 'Lost', 'Again', 'Lockdown', 'Galore', 'Sosa', 'Scars', 'Hurts', 'Train', 'Bug'][i]}`, `Artist ${i}`))),
    song(loveMeNot),
  ];
  const earlyBonus = combineBonus(undefined, tasteBonus('love', early, { taste }));
  const shown = rankSongs('love', early, undefined, earlyBonus).slice(0, PROTECTED_ROWS).map((h) => h.key);
  // After it painted: plays for a song below the fold, a personal-only upload and an unreleased song.
  const lateTrack = t('Love Lockdown (Live at the BRITs)', 'Kanye West', { source: 'youtube' });
  const unreleased = t('Love Everyone', 'Kanye West', { source: 'youtube', originalTitle: 'Kanye West - Love Everyone (Unreleased)' });
  const hits = [hit(playedLoveMeNot, 143), hit(lateTrack, 40, { liked: true }), hit(unreleased, 0, { origin: 'unreleased' })];
  const all = withPersonal(early, hits);
  const lateBonus = combineBonus(undefined, tasteBonus('love', all, { taste, hits }));
  const merged = mergeBelowShown('love', early, all, lateBonus, earlyBonus);
  assert.deepEqual(merged.slice(0, PROTECTED_ROWS).map((h) => h.key), shown);
  for (const id of [lateTrack.id, unreleased.id]) {
    const at = merged.findIndex((h) => h.key === id);
    assert.ok(at >= PROTECTED_ROWS, `${id} at ${at}`);
  }
  // Without `earlyBonus` the default (same bonus for both) is unchanged behaviour.
  assert.deepEqual(mergeBelowShown('love', early, all, lateBonus), mergeBelowShown('love', early, all, lateBonus, lateBonus));
});
