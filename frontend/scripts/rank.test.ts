// Unit tests for src/features/search/rank.ts. Run: npm test (node --test, native TS type stripping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SearchResults, Track } from '../src/api/types.ts';
import {
  applyFrozen,
  lyricLike,
  mergeBelowShown,
  normalize,
  pickTop,
  rankSongs,
  relevant,
  relevantResults,
  relevantSoundcloud,
  sameSong,
  upstreamBonus,
  versionFlags,
} from '../src/features/search/rank.ts';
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

test('Spotify-first: Spotify order breaks ties among equal matches', () => {
  const q = 'j cole';
  const a = t('Neighbors', 'J. Cole', { id: 'a' });
  const b = t('Love Yourz', 'J. Cole', { id: 'b' });
  const data: SearchResults = { ...empty, query: q, songs: [b, a], spotify: true };
  const ranked = rankSongs(q, [item(a, 'ytm-song'), item(b, 'ytm-song')], undefined, upstreamBonus(data));
  assert.deepEqual(ranked.map((h) => h.key), ['b', 'a']);
});

test('Spotify order never lifts a cover, loop or slowed copy over the artist\'s own song', () => {
  const q = 'radiohead creep';
  const cover = t('Radiohead Creep', 'Aiden Yoo', { id: 'cover' });
  const slowed = t('creep - slowed + reverb', 'slō, twilight', { id: 'slowed' });
  const real = t('Creep', 'Radiohead', { id: 'real', duration: 239 });
  const data: SearchResults = { ...empty, query: q, songs: [cover, slowed, real], spotify: true };
  const ranked = rankSongs(
    q,
    [
      item(cover, 'ytm-song'),
      item(slowed, 'ytm-song'),
      item(real, 'ytm-song'),
      item(t('Creep', '[1 hourOriginal] Radiohead', { id: 'sc:loop', duration: 3823 }), 'soundcloud'),
      item(t('Radiohead - Creep (10 Hours)', 'Loops', { id: 'loop10' }), 'youtube'),
      item(t('Creep (Bass Boosted)', 'bassfan', { id: 'sc:bass' }), 'soundcloud'),
    ],
    undefined,
    upstreamBonus(data),
  );
  assert.equal(ranked[0]?.key, 'real');
  const idx = (k: string) => ranked.findIndex((h) => h.key === k);
  for (const k of ['cover', 'slowed', 'sc:loop', 'loop10', 'sc:bass']) assert.ok(idx(k) > idx('real'), k);
  // Asked for: the 10-hour loop leads.
  assert.equal(rankSongs('radiohead creep 10 hours', ranked)[0]?.key, 'loop10');
});

test('a title-only query never treats an uploader named like the song as a named artist', () => {
  const ranked = rankSongs('creep', [
    item(t('Creep', 'Radiohead', { id: 'real' }), 'ytm-song'),
    item(t('Radiohead (Blues Version)', 'creep', { id: 'sc:x' }), 'soundcloud'),
  ]);
  assert.equal(ranked[0]?.key, 'real');
});

test('song titles that contain loop words are not loops', () => {
  const songs = [item(t('10,000 Hours', 'Dan + Shay', { id: 'h' }), 'ytm-song'), item(t('On Repeat', 'Some Act', { id: 'r' }), 'ytm-song')];
  assert.ok((rankSongs('10,000 hours', songs).find((x) => x.key === 'h')?.score ?? 0) > 50);
  const long = item(t('Vampire', 'Olivia Rodrigo', { id: 'long', duration: 1500 }), 'ytm-song');
  const ok = item(t('Vampire', 'Olivia Rodrigo', { id: 'ok', duration: 219 }), 'ytm-song');
  assert.equal(rankSongs('olivia rodrigo vampire', [long, ok])[0]?.key, 'ok'); // "olivia" does not ask for "live"
});

test('extended mixes rank under the original unless asked for', () => {
  const songs = [item(t('Yebisah - Extended Mix', 'Mark Knight', { id: 'ext' }), 'ytm-song'), item(t('Yebisah', 'Mark Knight', { id: 'og' }), 'ytm-song')];
  assert.equal(rankSongs('yebisah', songs)[0]?.key, 'og');
  assert.equal(rankSongs('yebisah extended', songs)[0]?.key, 'ext');
});

test('rows already on screen keep their places when late sources arrive', () => {
  const q = 'chief keef almighty so';
  const early = [item(t('Love Sosa', 'Chief Keef', { id: 'a' }), 'ytm-song'), item(t('Faneto', 'Chief Keef', { id: 'b' }), 'ytm-song')];
  const leak = item(t('Almighty So', 'Chief Keef', { id: 'sc:1', source: 'soundcloud' }), 'soundcloud');
  const before = rankSongs(q, early).map((h) => h.key);
  const after = mergeBelowShown(q, early, [...early, leak]).map((h) => h.key);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.at(-1), 'sc:1');
});

// ------------------------------------------------------------------ relevance cutoff

test('relevance: gibberish shares nothing with popular filler', () => {
  const q = 'qzxvjwkqpzzxq zzqxj';
  assert.equal(relevant(q, 'All I Want for Christmas Is You', 'Mariah Carey', 'Merry Christmas'), false);
  assert.equal(relevant(q, 'ᝎᝑᝎᝊᝍᝍᝊ꒫꒫꒫', 'ᝥᝪᝥᝪᝮ'), false); // filler in another script
  const data: SearchResults = {
    ...empty,
    query: q,
    top: { type: 'artist', artist: { browseId: 'UC1', name: 'Gummibär' } },
    songs: [t('All I Want for Christmas Is You', 'Mariah Carey', { source: 'spotify' }), t('Bluey Theme Tune', 'Bluey')],
    youtube: [t('GRIMACE', 'CG5')],
    artists: [{ browseId: 'UC2', name: 'Bluey' }],
    albums: [{ browseId: 'MP1', title: 'The Gummy Bear Album', artist: 'Gummibär', kind: 'album' }],
    playlists: [{ playlistId: 'PL1', title: 'Kids hits', author: 'YouTube' }],
  };
  const out = relevantResults(data).data;
  assert.equal(out.top, null);
  for (const k of ['songs', 'youtube', 'artists', 'albums', 'playlists'] as const) assert.equal(out[k].length, 0, k);
  assert.deepEqual(relevantSoundcloud(q, { tracks: [t('Bluey', 'x')], sets: [{ playlistId: 's', title: 'mix' }] }), { tracks: [], sets: [] });
});

test('relevance: misspellings, prefixes, run-together names and single-word artists survive', () => {
  assert.ok(relevant('kanyee', 'Runaway', 'Kanye West'));
  assert.ok(relevant('kayne', 'Runaway', 'Kanye West')); // swapped letters
  assert.ok(relevant('rhianna', 'Umbrella', 'Rihanna'));
  assert.ok(relevant('jayz', 'Empire State of Mind', 'JAY-Z'));
  assert.ok(relevant('acdc', 'Thunderstruck', 'AC/DC'));
  assert.ok(relevant('kendrik lamar humble', 'HUMBLE.', 'Kendrick Lamar'));
  assert.ok(relevant('radioh', 'Creep', 'Radiohead'));
  assert.ok(relevant('jcole', 'No Role Modelz', 'J. Cole'));
  assert.ok(relevant('drake', 'Hotline Bling', 'Drake'));
  assert.ok(relevant('yebu', 'Kanye West / YEBU', 'So Soon (V1)'));
  assert.ok(relevant('the weeknd', 'Blinding Lights', 'The Weeknd'));
  assert.equal(relevant('yebu', 'Ye', 'Burna Boy'), false);
  assert.equal(relevant('the weeknd', 'The Way', 'Ariana Grande'), false); // "the" alone is not a match
});

test('relevance: non-Latin queries match native titles and keep romanized credits', () => {
  assert.ok(relevant('夜に駆ける', '夜に駆ける', 'YOASOBI'));
  assert.ok(relevant('夜に', '夜に駆ける', 'YOASOBI')); // unspaced CJK: a part of the title
  assert.ok(relevant('夜に駆ける', 'Yoru ni Kakeru', 'YOASOBI')); // cannot be judged: kept
  assert.equal(relevant('夜に駆ける', '群青', 'YOASOBI'), false);
});

test('relevance: a lyrics query keeps YT Music\'s top songs, not Spotify filler', () => {
  const q = 'is this the real life is this just fantasy';
  assert.ok(lyricLike(q));
  assert.equal(lyricLike('qzxvjwkqpzzxq zzqxj bvc'), false);
  const queen = t('Bohemian Rhapsody', 'Queen', { id: 'queen', source: 'youtube' });
  const data: SearchResults = {
    ...empty,
    query: q,
    songs: [queen, t('With Or Without You', 'Vika Barcellos', { source: 'spotify' }), t('Is This the Real Life', 'Emery', { id: 'emery', source: 'spotify' })],
  };
  const { data: out, lyricKeys } = relevantResults(data);
  assert.deepEqual(out.songs.map((s) => s.id), ['queen', 'emery']);
  assert.deepEqual(lyricKeys, ['queen']);
  const ranked = rankSongs(q, out.songs.map((s) => item(s, 'ytm-song')), undefined, upstreamBonus(out, lyricKeys));
  assert.equal(ranked[0]?.key, 'queen');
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

test('letter-like symbols in names match plain searches', () => {
  assert.equal(normalize('A$AP Rocky'), 'asap rocky');
  assert.equal(normalize('Ke$ha'), 'kesha');
  assert.equal(normalize('$uicideboy$'), 'suicideboys');
  assert.equal(normalize('P!nk'), 'pink');
  assert.equal(normalize('Panic! at the Disco'), 'panic at the disco');
  assert.equal(normalize('$5 bill'), '5 bill');
});

test('relevance: an artist YT Music resolved twice keeps its card, songs and albums under an alias', () => {
  // "ye" is Kanye West: no word in common, but YT Music's top result and its artist search agree.
  const kanye = { browseId: 'UCkanye', name: 'Kanye West' };
  const data: SearchResults = {
    ...empty,
    query: 'ye',
    top: { type: 'artist', artist: kanye },
    artists: [kanye, { browseId: 'UCyeali', name: 'Ye Ali' }, { browseId: 'UCx', name: 'Someone' }],
    songs: [t('Runaway', 'Kanye West, Pusha T', { id: 'run' }), t('Paper Planes', 'M.I.A.', { id: 'mia' })],
    albums: [
      { browseId: 'MP1', title: 'Donda', artist: 'Kanye West', kind: 'album' },
      { browseId: 'MP2', title: 'Watch the Throne', artist: 'JAY-Z & Kanye West', kind: 'album' },
      { browseId: 'MP3', title: 'Thriller', artist: 'Michael Jackson', kind: 'album' },
    ],
  };
  const out = relevantResults(data).data;
  assert.equal(out.top?.type === 'artist' && out.top.artist.browseId, 'UCkanye');
  assert.deepEqual(out.artists.map((a) => a.browseId), ['UCkanye', 'UCyeali']);
  assert.deepEqual(out.songs.map((s) => s.id), ['run']);
  assert.deepEqual(out.albums.map((a) => a.browseId), ['MP1', 'MP2']);
  const pick = pickTop('ye', out, rankSongs('ye', out.songs.map((s) => item(s, 'ytm-song'))));
  assert.ok(pick?.kind === 'result' && pick.top.type === 'artist' && pick.top.artist.browseId === 'UCkanye');
  // Only one signal (top result alone): not trusted, as with gibberish.
  const lone = relevantResults({ ...data, artists: [{ browseId: 'UCx', name: 'Someone' }, kanye] }).data;
  assert.equal(lone.top, null);
  assert.deepEqual(lone.albums, []);
});
