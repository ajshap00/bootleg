// Unit tests for src/features/search/rank.ts. Run: npm test (node --test, native TS type stripping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SearchResults, Track } from '../src/api/types.ts';
import { applyFrozen, normalize, pickTop, rankSongs, sameSong, serverOrder, versionFlags } from '../src/features/search/rank.ts';
import type { Hit, Origin } from '../src/features/search/rank.ts';

let n = 0;
function t(title: string, artist: string, extra: Partial<Track> = {}): Track {
  n += 1;
  const id = extra.id ?? `v${n}`;
  return {
    id,
    videoId: id,
    source: 'ytmusic',
    title,
    originalTitle: title,
    artist,
    duration: 180,
    labels: [],
    ...extra,
  };
}
const item = (track: Track, origin: Origin) => ({ track, origin });
const empty: SearchResults = { query: '', top: null, songs: [], albums: [], artists: [], playlists: [], youtube: [] };

test('normalize strips accents, punctuation and keeps non-Latin letters', () => {
  assert.equal(normalize("Beyoncé - Don't Stop (feat. JAY-Z)"), 'beyonce dont stop feat jay z');
  assert.equal(normalize('夜に駆ける!'), '夜に駆ける');
});

test('not-on-streaming leak from SoundCloud beats a weak streaming match', () => {
  const ranked = rankSongs('chief keef almighty so', [
    item(t('Love Sosa', 'Chief Keef', { views: 300_000_000 }), 'ytm-song'),
    item(t('Faneto', 'Chief Keef', { views: 200_000_000 }), 'ytm-song'),
    item(t('Almighty So', 'Chief Keef', { id: 'sc:1', source: 'soundcloud', views: 40_000 }), 'soundcloud'),
  ]);
  assert.equal(ranked[0]?.key, 'sc:1');
});

test('artist + title in the query: the exact title wins over the artist hits', () => {
  const ranked = rankSongs('drake hotline bling', [
    item(t('God\'s Plan', 'Drake', { views: 2e9 }), 'ytm-song'),
    item(t('Hotline Bling', 'Drake'), 'ytm-song'),
  ]);
  assert.equal(ranked[0]?.track.title, 'Hotline Bling');
});

test('junk versions sink unless the query asks for them', () => {
  const songs = [
    item(t('Halo (Karaoke Version)', 'Karaoke Hits'), 'youtube'),
    item(t('Halo (Slowed + Reverb)', 'some uploader'), 'youtube'),
    item(t('Halo', 'Beyoncé'), 'ytm-song'),
    item(t('Halo (8D Audio)', '8D Tunes'), 'youtube'),
  ];
  assert.equal(rankSongs('halo', songs)[0]?.track.artist, 'Beyoncé');
  assert.match(rankSongs('halo slowed', songs)[0]?.track.title ?? '', /Slowed/);
});

test('titles that merely contain version words are not junk', () => {
  const live = versionFlags(t('Live Your Life', 'T.I.'));
  assert.equal(live.has('live'), false);
  const cover = versionFlags(t('Cover Girl', 'RuPaul'));
  assert.equal(cover.has('cover'), false);
  const ranked = rankSongs('live your life', [item(t('Live Your Life', 'T.I.'), 'ytm-song'), item(t('Your Life', 'Someone'), 'ytm-song')]);
  assert.equal(ranked[0]?.track.title, 'Live Your Life');
});

test('cross-source duplicates collapse to the best copy', () => {
  const ranked = rankSongs('sky lil uzi', [
    item(t('Sky', 'Lil Uzi Vert', { id: 'yt1', originalTitle: 'Lil Uzi Vert - Sky (Official Video)', source: 'youtube', duration: 200, views: 9e6 }), 'youtube'),
    item(t('Sky', 'Lil Uzi Vert', { id: 'sc:9', source: 'soundcloud', duration: 185 }), 'soundcloud'),
    item(t('Sky', 'Lil Uzi Vert', { id: 'ytm1', duration: 186 }), 'ytm-song'),
    item(t('Sky', 'Lil Uzi Vert', { id: 'vid1', duration: 210 }), 'ytm-video'),
  ]);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0]?.key, 'ytm1');
});

test('official SoundCloud beats a YT Music video copy; YouTube most-viewed beats YouTube less-viewed', () => {
  const a = rankSongs('x', [
    item(t('Song', 'Artist', { id: 'vid', duration: 190 }), 'ytm-video'),
    item(t('Song', 'Artist', { id: 'sc:2', labels: ['official'] }), 'soundcloud'),
  ]);
  assert.equal(a[0]?.key, 'sc:2');
  const b = rankSongs('artist song', [
    item(t('Song', 'Artist', { id: 'low', views: 1000 }), 'youtube'),
    item(t('Song', 'Artist', { id: 'high', views: 5e6 }), 'youtube'),
  ]);
  assert.equal(b.length, 1);
  assert.equal(b[0]?.key, 'high');
});

test('different versions never collapse', () => {
  const base = t('Sky', 'Lil Uzi Vert');
  for (const v of ['Sky (Live)', 'Sky (Remix)', 'Sky (Sped Up)', 'Sky (Slowed)', 'Sky (Demo)', 'Sky (OG)', 'Sky - Live at Rolling Loud']) {
    assert.equal(sameSong(base, t(v, 'Lil Uzi Vert')), false, v);
  }
  assert.equal(sameSong(base, t('Sky (Official Audio)', 'Lil Uzi Vert')), true);
  assert.equal(sameSong(base, t('Sky', 'Someone Else')), false);
});

test('pinned rows keep their copy when a better duplicate arrives late', () => {
  const ranked = rankSongs(
    'sky',
    [item(t('Sky', 'Lil Uzi Vert', { id: 'vid' }), 'ytm-video'), item(t('Sky', 'Lil Uzi Vert', { id: 'sc:5', labels: ['official'] }), 'soundcloud')],
    new Set(['vid']),
  );
  assert.deepEqual(ranked.map((h) => h.key), ['vid']);
});

test('applyFrozen keeps frozen order and never inserts above the protected rows', () => {
  const h = (key: string, score: number): Hit => ({ key, score, origin: 'youtube', track: t(key, 'a', { id: key }) });
  const frozen = ['a', 'b', 'c', 'd'];
  const ranked = [h('new1', 99), h('a', 90), h('b', 80), h('new2', 75), h('c', 70), h('d', 60)];
  assert.deepEqual(applyFrozen(frozen, ranked, 2).map((x) => x.key), ['a', 'b', 'new1', 'new2', 'c', 'd']);
  assert.deepEqual(applyFrozen(frozen, ranked, 10).map((x) => x.key), ['a', 'b', 'c', 'd', 'new1', 'new2']);
});

test('top result: artist pick stays, strong set match wins, else best song', () => {
  const artistTop: SearchResults = { ...empty, top: { type: 'artist', artist: { browseId: 'UC1', name: 'Chief Keef' } } };
  const songs = rankSongs('chief keef', [item(t('Love Sosa', 'Chief Keef'), 'ytm-song')]);
  assert.equal(pickTop('chief keef', artistTop, songs)?.kind, 'result');

  const q = 'chief keef almighty so';
  const leak = rankSongs(q, [item(t('Love Sosa', 'Chief Keef'), 'ytm-song'), item(t('Almighty So', 'Chief Keef', { id: 'sc:7' }), 'soundcloud')]);
  const set = { playlistId: 'sc:set1', title: 'Almighty So', author: 'Chief Keef' };
  const pick = pickTop(q, empty, leak, [set]);
  assert.ok(pick?.kind === 'result' && pick.top.type === 'playlist' && pick.top.playlist.playlistId === 'sc:set1');
  const noSet = pickTop(q, empty, leak);
  assert.ok(noSet?.kind === 'song' && noSet.hit.key === 'sc:7');

  const halo = rankSongs('halo', [item(t('Halo', 'Beyoncé'), 'ytm-song')]);
  const single = { ...empty, albums: [{ browseId: 'MP1', title: 'Halo', artist: 'Beyoncé', kind: 'single' as const }] };
  assert.equal(pickTop('halo', single, halo)?.kind, 'song');
});

test('Spotify-first: official rows keep relevance slots but follow the server order', () => {
  const q = 'j cole';
  const a = t('Neighbors', 'J. Cole', { id: 'a' });
  const b = t('Love Yourz', 'J. Cole', { id: 'b' });
  const leak = t('J. Cole - Leak Song', 'fan', { id: 'sc:1', title: 'Leak Song (J Cole)' });
  const ranked = rankSongs(q, [item(a, 'ytm-song'), item(b, 'ytm-song'), item(leak, 'soundcloud')]);
  const ordered = serverOrder(ranked, [b, a]);
  const officialKeys = ordered.filter((h) => h.origin === 'ytm-song').map((h) => h.key);
  assert.deepEqual(officialKeys, ['b', 'a']);
  assert.equal(ordered.findIndex((h) => h.key === 'sc:1'), ranked.findIndex((h) => h.key === 'sc:1'));
});

test('Spotify-first: an album beats its own title track for the top card', () => {
  const q = '4 your eyez only';
  const song = rankSongs(q, [item(t('4 Your Eyez Only', 'J. Cole', { views: 90_000_000 }), 'ytm-song')]);
  const album = { browseId: 'MPREb_4', title: '4 Your Eyez Only', artist: 'J. Cole', kind: 'album' as const };
  const spotify: SearchResults = { ...empty, albums: [album], spotify: true };
  const pick = pickTop(q, spotify, song);
  assert.ok(pick?.kind === 'result' && pick.top.type === 'album' && pick.top.album.browseId === 'MPREb_4');
  assert.equal(pickTop(q, { ...spotify, spotify: false }, song)?.kind, 'song'); // YT-only: unchanged
});
