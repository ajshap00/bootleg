/**
 * Pure relevance ranking for the unified search results: scores tracks from every source against
 * the query, collapses cross-source copies of the same song, picks the top result, and keeps a
 * frozen order stable while late sources arrive. No React, no DOM; `scripts/rank.test.ts` runs it.
 *
 * Ported in spirit from backend/app/spotify_match.py and titles.py. Regexes avoid lookbehind
 * (older iOS Safari throws on it at module load) and run on `normalize`d text, where `\b` is safe.
 */
import type {
  AlbumSummary,
  ArtistSummary,
  PersonalHit,
  PersonalSearchResults,
  SearchResults,
  SoundCloudResults,
  TasteProfile,
  TopResult,
  Track,
  YtPlaylistSummary,
} from '../../api/types';

/** Which list a track came from (not `track.source`: YT Music videos and yt-dlp results share it). */
export type Origin = 'ytm-song' | 'ytm-video' | 'soundcloud' | 'youtube';

/** The mark shown on a row: YT Music songs and videos share one. */
export type SourceKind = 'ytmusic' | 'soundcloud' | 'youtube';

export const sourceName: Record<SourceKind, string> = { ytmusic: 'YouTube Music', soundcloud: 'SoundCloud', youtube: 'YouTube' };

export const originSource = (o: Origin): SourceKind => (o === 'ytm-song' || o === 'ytm-video' ? 'ytmusic' : o);

export interface Hit {
  track: Track;
  origin: Origin;
  /** Stable row identity: the track id. */
  key: string;
  score: number;
}

// ------------------------------------------------------------------ text

/** Lowercase, strip accents and punctuation (non-Latin letters kept), collapse spaces. */
export function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/['’‘`]/g, '')
    // Letter-like symbols inside names read as letters: A$AP, Ke$ha, $uicideboy$, P!nk.
    .replace(/\$(?=\p{L})|(\p{L})\$/gu, (_m, l: string | undefined) => `${l ?? ''}s`)
    .replace(/(\p{L})!(?=\p{L})/gu, '$1i')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/_/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

const FILLER = new Set(['feat', 'ft', 'featuring', 'prod', 'by', 'x', 'and', 'with']);

/** Query/title tokens without collaboration filler ("feat", "x", "&"). */
export function tokens(text: string): string[] {
  return normalize(text).split(' ').filter((t) => t && !FILLER.has(t));
}

const BRACKETS = /[([{（【][^)\]}）】]*[)\]}）】]/g;
const DASH = /\s+[-–—]\s+/;
const FEAT = /\s(?:feat|ft|featuring)\b\.?.*$/i;

/** Text inside brackets: "(Official Video)", "[Lyrics]", "(feat. X)". */
function bracketParts(raw: string): string[] {
  return (raw.match(BRACKETS) ?? []).map((g) => g.slice(1, -1));
}

/** The song name alone: no brackets, dash suffixes, or "feat." tail. "Song (Remix) - Live" -> "song". */
export function coreTitle(title: string): string {
  const head = title.replace(BRACKETS, ' ').split(DASH)[0] ?? '';
  return normalize(head.replace(FEAT, ' '));
}

// ------------------------------------------------------------------ versions and junk

/** Different recordings. Strong words count anywhere in the title; loose words only inside brackets or dash suffixes. */
const STRONG: Record<string, RegExp> = {
  live: /\blive (?:at|from|in|on)\b|\ben vivo\b|\bao vivo\b/,
  remix: /\b(?:remix|rmx|mashup)\b/,
  sped_up: /\b(?:sped ?up|speed ?up|nightcore)\b/,
  slowed: /\bslowed\b/,
  cover: /\b(?:cover by|cover of|originally performed|made popular)\b|\bcover$/,
  karaoke: /\bkaraoke\b/,
  instrumental: /\binstrumental\b/,
  demo: /\b(?:snippet|leak|leaked|unreleased)\b/,
  '8d': /\b8d\b/,
};
const LOOSE: Record<string, RegExp> = {
  live: /\b(?:live|concert|unplugged)\b/,
  remix: /\b(?:remix|rmx|mix|edit|bootleg|flip|vip|rework)\b/,
  slowed: /\b(?:slowed|reverb)\b/,
  acoustic: /\b(?:acoustic|stripped)\b/,
  demo: /\b(?:demo|snippet|leak|leaked|unreleased)\b/,
  og: /\b(?:og|original version)\b/,
  cover: /\b(?:cover|tribute)\b/,
  instrumental: /\b(?:instrumental|inst|acapella|a cappella)\b/,
  extended: /\bextended\b/,
};
/** Qualifiers that never change which recording it is ("Radio Edit", "Original Mix"). */
const NEUTRAL = /\b(?:radio edit|original mix|single version|album version|(?:\d{4} )?remaster(?:ed)?(?: version)?(?: \d{4})?)\b/g;

/** Bracketed and dash-suffix qualifiers of the title and the uploader name, normalized. */
function qualifiers(track: Pick<Track, 'title' | 'originalTitle' | 'artist'>): string {
  const parts = [...bracketParts(track.originalTitle), ...bracketParts(track.title), ...bracketParts(track.artist)];
  return normalize([...parts, ...track.originalTitle.split(DASH).slice(1), ...track.title.split(DASH).slice(1)].join(' '));
}

/** Version flags from the raw title, the cleaned title and the source labels. */
export function versionFlags(track: Pick<Track, 'title' | 'originalTitle' | 'labels'>): Set<string> {
  const flags = new Set<string>();
  const whole = normalize(`${track.originalTitle} ${track.title}`);
  for (const [k, rx] of Object.entries(STRONG)) if (rx.test(whole)) flags.add(k);
  const dashTail = track.title.split(DASH).slice(1);
  const loose = [...bracketParts(track.originalTitle), ...bracketParts(track.title), ...dashTail]
    .map((p) => normalize(p).replace(NEUTRAL, ' '));
  for (const part of loose) for (const [k, rx] of Object.entries(LOOSE)) if (rx.test(part)) flags.add(k);
  for (const l of track.labels) {
    if (l === 'live' || l === 'remix' || l === 'sped_up' || l === 'slowed') flags.add(l);
    if (l === 'leak') flags.add('demo');
  }
  return flags;
}

/** Low-value uploads, penalized unless the query asks for them. `ask` tests the normalized query. */
const JUNK: { id: string; hit: RegExp; ask: RegExp }[] = [
  { id: 'karaoke', hit: /\b(?:karaoke|backing track)\b/, ask: /karaoke/ },
  { id: 'instrumental', hit: /\b(?:instrumental|inst)\b/, ask: /instrumental|inst\b/ },
  { id: 'lyrics', hit: /\b(?:lyrics?|lyric video)\b/, ask: /lyric/ },
  { id: '8d', hit: /\b8d\b/, ask: /\b8d\b/ },
  { id: 'slowed', hit: /\b(?:slowed|reverb)\b/, ask: /slowed|reverb/ },
  { id: 'sped_up', hit: /\b(?:sped ?up|speed ?up|nightcore)\b/, ask: /sped|speed|nightcore/ },
  { id: 'type_beat', hit: /\btype ?beat\b|\bfree beat\b/, ask: /\bbeat\b/ },
  { id: 'reaction', hit: /\b(?:reaction|reacts?|reacting|review)\b/, ask: /react|review/ },
  { id: 'cover', hit: /\bin the style of\b/, ask: /cover|tribute/ },
  // Tested on bracket / dash qualifiers only (`qualifiers`): "10,000 Hours" and "On Repeat" are songs.
  { id: 'loop', hit: /\b(?:\d+ hours?|one hour|an hour|loop(?:ed)?|on repeat)\b/, ask: /\b(?:hours?|loop|repeat)\b/ },
  { id: 'bass_boost', hit: /\bbass ?boost(?:ed)?\b/, ask: /bass/ },
];
/** A single song is rarely this long: a loop, a compilation or a full set, unless the query asks for one. */
const LONG_SECONDS = 20 * 60;
const ASKS_LONG = /\b(?:hours?|loop|repeat|mix|full|album|tape|set|compilation|playlist|live|concert)\b/;
const COVER_ACT = /karaoke|tribute|cover|string quartet|lullaby|music box|hit crew|8d|nightcore/;
const LYRIC_SCREEN = /\blyrics?\b/;
/** Same-song versions that are fine but rank under the studio cut unless asked for. */
const MILD: { flag: string; ask: RegExp }[] = [
  { flag: 'live', ask: /\blive\b/ },
  { flag: 'remix', ask: /remix|mix\b|edit\b/ },
  { flag: 'acoustic', ask: /acoustic|stripped/ },
  { flag: 'extended', ask: /extended/ },
];

// ------------------------------------------------------------------ scoring

const PRIOR: Record<Origin, number> = { 'ytm-song': 6, 'ytm-video': 3, soundcloud: 2, youtube: 0 };
const SC_OFFICIAL_PRIOR = 4;
// Larger than an artist-plus-title match is worth over an artist-only one, so junk sinks below real songs.
const JUNK_PENALTY = 45;
const MILD_PENALTY = 6;
// A catalog song whose title names an artist the query names, credited to someone else: a cover or
// tribute ("Radiohead Creep" by another act). Sinks it under the named artist's own song.
const OTHER_ARTIST_PENALTY = 20;

/** Credited artists: "A, B & C feat. D" -> [["a"], ["b"], ["c"], ["d"]] as token lists. */
function artistTokenSets(artist: string): string[][] {
  return artist
    .split(/\s*(?:,|;|&|\/|\+|\bx\b|\band\b|\bwith\b|\bfeat\.?|\bft\.?|\bfeaturing\b)\s*/i)
    .map((a) => tokens(a))
    .filter((t) => t.length > 0);
}

interface Match {
  /** 1 exact title, 0.8 title starts with the query, below that token overlap. */
  title: number;
  /** 1 when a credited artist's full name is in the query; partial share otherwise. */
  artist: number;
  /** Share of query tokens found anywhere (title, artist, raw title). */
  coverage: number;
}

/** Last query token may be half-typed: let it prefix-match when it has 3+ letters. */
function has(words: readonly string[], token: string, last: boolean): boolean {
  return words.includes(token) || (last && token.length >= 3 && words.some((w) => w.startsWith(token)));
}

/** How well `title` by `artist` (plus any raw text) answers the query tokens `q`. */
export function matchText(q: readonly string[], title: string, artist: string, raw = ''): Match {
  if (q.length === 0) return { title: 0, artist: 0, coverage: 0 };
  const core = coreTitle(title);
  const t = core ? core.split(' ').filter((w) => !FILLER.has(w)) : [];
  const credited = artistTokenSets(artist);
  const rawWords = tokens(raw);
  const everything = new Set([...t, ...credited.flat(), ...rawWords]);

  // Remove a credited artist's name from the query; what is left should be the title.
  let residual = q.slice();
  let artistScore = 0;
  const named = credited.find((a) => a.every((w) => q.includes(w)));
  if (named) {
    artistScore = 1;
    residual = q.filter((w) => !named.includes(w));
  } else {
    // "Artist - Title" uploads under a channel name: the artist sits in the raw title.
    const rawArtist = rawWords.filter((w) => !t.includes(w));
    const inQuery = rawArtist.filter((w) => q.includes(w));
    const all = credited.flat();
    const credit = all.filter((w) => q.includes(w));
    if (inQuery.length >= 2 || (inQuery.length >= 1 && inQuery.length === rawArtist.length)) {
      artistScore = 0.8;
      residual = q.filter((w) => !inQuery.includes(w));
    } else if (credit.length > 0) {
      artistScore = credit.length / Math.max(all.length, 1) * 0.6;
      residual = q.filter((w) => !credit.includes(w));
    }
  }

  let titleScore = 0;
  if (residual.length > 0 && t.length > 0) {
    const r = residual.join(' ');
    const tj = t.join(' ');
    if (tj === r) titleScore = 1;
    else if (tj.startsWith(`${r} `) || (residual.length > 1 && tj.startsWith(r))) titleScore = 0.8;
    else {
      const lastIdx = residual.length - 1;
      const found = residual.filter((w, i) => has(t, w, i === lastIdx)).length;
      const recall = found / residual.length;
      const precision = found / t.length;
      titleScore = 0.7 * recall * (0.4 + 0.6 * precision);
    }
  }
  const lastIdx = q.length - 1;
  const coverage = q.filter((w, i) => has([...everything], w, i === lastIdx)).length / q.length;
  return { title: titleScore, artist: artistScore, coverage };
}

function base(m: Match): number {
  return 50 * m.title + 25 * m.artist + 15 * m.coverage;
}

/** Relevance of one track to the query (higher is better). */
export function scoreTrack(query: string, track: Track, origin: Origin): number {
  const q = tokens(query);
  const nq = normalize(query);
  const m = matchText(q, track.title, track.artist, track.originalTitle);
  let score = base(m);
  score += origin === 'soundcloud' && track.labels.includes('official') ? SC_OFFICIAL_PRIOR : PRIOR[origin];
  // Popularity tiebreak: at most 3 points (a billion views).
  if (track.views && track.views > 0) score += Math.min(3, Math.log10(track.views) / 3);

  const flags = versionFlags(track);
  const rawNorm = normalize(`${track.originalTitle} ${track.title}`);
  const artistNorm = normalize(track.artist);
  for (const j of JUNK) {
    if (j.ask.test(nq)) continue;
    const hit = j.id === 'lyrics' ? LYRIC_SCREEN.test(normalize(track.originalTitle)) : j.hit.test(j.id === 'loop' ? qualifiers(track) : rawNorm);
    const coverAct = j.id === 'cover' && (flags.has('cover') || COVER_ACT.test(artistNorm));
    // A lyric video is the song with words on screen: worth a small nudge only.
    if (hit || coverAct) score -= j.id === 'lyrics' ? 4 : JUNK_PENALTY;
  }
  if (track.duration >= LONG_SECONDS && !ASKS_LONG.test(nq)) score -= JUNK_PENALTY;
  for (const v of MILD) if (flags.has(v.flag) && !v.ask.test(nq)) score -= MILD_PENALTY;
  return score;
}

/**
 * Catalog-credited artists whose whole name is in the query, with words left over for a title
 * ("radiohead creep" names Radiohead; "creep" names no one even if an uploader is called "creep").
 */
export function namedArtists(q: readonly string[], items: readonly { track: Track; origin: Origin }[]): string[][] {
  const named = new Map<string, string[]>();
  for (const i of items) {
    if (i.origin !== 'ytm-song') continue;
    for (const a of artistTokenSets(i.track.artist)) if (a.length < q.length && a.every((w) => q.includes(w))) named.set(a.join(' '), a);
  }
  return [...named.values()];
}

/** A catalog song titled after an artist the query names but credited to another act. */
function titledAfterOther(track: Track, origin: Origin, named: readonly string[][]): boolean {
  if (origin !== 'ytm-song' || named.length === 0) return false;
  const credited = artistTokenSets(track.artist).map((a) => a.join(' '));
  if (named.some((n) => credited.includes(n.join(' ')))) return false;
  const title = normalize(track.title).split(' ');
  return named.some((n) => n.every((w) => title.includes(w)));
}

function scoreAll(query: string, items: readonly { track: Track; origin: Origin }[], bonus?: ReadonlyMap<string, number>): Hit[] {
  const named = namedArtists(tokens(query), items);
  return items.map((i) => {
    let score = scoreTrack(query, i.track, i.origin) + (bonus?.get(i.track.id) ?? 0);
    if (titledAfterOther(i.track, i.origin, named)) score -= OTHER_ARTIST_PENALTY;
    return { ...i, key: i.track.id, score };
  });
}

// ------------------------------------------------------------------ dedupe

/** Best copy of a song: official YT Music song > official SoundCloud > SoundCloud > YT Music video > YouTube. */
export function tier(h: Pick<Hit, 'track' | 'origin'>): number {
  switch (h.origin) {
    case 'ytm-song':
      return 5;
    case 'soundcloud':
      return h.track.labels.includes('official') ? 4 : 3;
    case 'ytm-video':
      return 2;
    case 'youtube':
      return 1;
  }
}

const compact = (s: string) => normalize(s).replace(/ /g, '');
const DURATION_SLACK = 40;

function artistsOverlap(a: Track, b: Track): boolean {
  const names = (t: Track) => artistTokenSets(t.artist).map((x) => x.join('')).filter((x) => x.length >= 2);
  const hay = (t: Track) => compact(`${t.artist} ${t.originalTitle}`);
  return names(a).some((n) => hay(b).includes(n)) || names(b).some((n) => hay(a).includes(n));
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}

/** Same recording on two sources: same id, or same song name, artist and version (live/remix/sped up/OG... never merge). */
export function sameSong(a: Track, b: Track): boolean {
  if (a.videoId === b.videoId || a.id === b.id) return true;
  const ca = coreTitle(a.title);
  if (!ca || ca !== coreTitle(b.title)) return false;
  if (a.duration > 0 && b.duration > 0 && Math.abs(a.duration - b.duration) > DURATION_SLACK) return false;
  if (!sameSet(versionFlags(a), versionFlags(b))) return false;
  return artistsOverlap(a, b);
}

const RECORDING_SLACK = 5;

/**
 * Stricter `sameSong` for treating one downloaded file as another id's audio: same song name,
 * overlapping artists, same version flags, duration within 5 s and the same explicit flag when
 * both are known. Mixtape segments never match (they share their parent video's file).
 */
export function sameRecording(a: Track, b: Track): boolean {
  if (a.segmentStart != null || b.segmentStart != null || a.parentVideoId || b.parentVideoId) return false;
  if (a.videoId === b.videoId) return true;
  const ca = coreTitle(a.title);
  if (!ca || ca !== coreTitle(b.title)) return false;
  if (a.duration > 0 && b.duration > 0 && Math.abs(a.duration - b.duration) > RECORDING_SLACK) return false;
  if (typeof a.explicit === 'boolean' && typeof b.explicit === 'boolean' && a.explicit !== b.explicit) return false;
  if (!sameSet(versionFlags(a), versionFlags(b))) return false;
  return artistsOverlap(a, b);
}

/**
 * Score, dedupe and sort. Each group of copies shows its best copy (by `tier`) and ranks by the
 * best score among its copies; `bonus` adds upstream evidence per key (`upstreamBonus`). Keys in `pinned` (rows already on screen) always keep their row,
 * so a late better copy never replaces what the user sees.
 */
export function rankSongs(
  query: string,
  items: readonly { track: Track; origin: Origin }[],
  pinned?: ReadonlySet<string>,
  bonus?: ReadonlyMap<string, number>,
): Hit[] {
  const hits = scoreAll(query, items, bonus);
  const order = hits.slice().sort((a, b) => {
    const pa = pinned?.has(a.key) ? 1 : 0;
    const pb = pinned?.has(b.key) ? 1 : 0;
    return pb - pa || tier(b) - tier(a) || b.score - a.score;
  });
  const groups: { rep: Hit; score: number }[] = [];
  for (const h of order) {
    const g = groups.find((x) => sameSong(x.rep.track, h.track));
    if (g) g.score = Math.max(g.score, h.score);
    else groups.push({ rep: h, score: h.score });
  }
  return groups
    .map((g) => ({ ...g.rep, score: g.score }))
    .sort((a, b) => b.score - a.score || tier(b) - tier(a));
}

/** Rank one source's list on its own (SoundCloud / YouTube chips): no dedupe beyond identical ids. */
export function rankList(query: string, items: readonly { track: Track; origin: Origin }[]): Hit[] {
  const seen = new Set<string>();
  const unique = items.filter((i) => (seen.has(i.track.id) ? false : (seen.add(i.track.id), true)));
  return scoreAll(query, unique).sort((a, b) => b.score - a.score);
}

// ------------------------------------------------------------------ stable order

/** Rows this close to the top never move once frozen (about one phone screen). */
export const PROTECTED_ROWS = 10;

/**
 * The single re-rank when the late sources arrive: the top `PROTECTED_ROWS` of the YT-Music-only
 * view (`early`, already on screen) keep their places and copies; everything else from `all` is
 * ranked in below them. `earlyBonus` is the bonus the early view was ranked with when it differs
 * from `bonus` (personal rows or plays that arrived after it painted), so `shown` matches the screen.
 */
export function mergeBelowShown(
  query: string,
  early: readonly { track: Track; origin: Origin }[],
  all: readonly { track: Track; origin: Origin }[],
  bonus?: ReadonlyMap<string, number>,
  earlyBonus: ReadonlyMap<string, number> | undefined = bonus,
): Hit[] {
  const shown = rankSongs(query, early, undefined, earlyBonus).slice(0, PROTECTED_ROWS).map((h) => h.key);
  return applyFrozen(shown, rankSongs(query, all, new Set(shown), bonus), shown.length);
}

/**
 * Keep a frozen order stable: frozen rows stay in their order (rows that vanished drop out), new
 * rows go in by score but never above index `protect`, so nothing above the fold moves.
 */
export function applyFrozen(frozen: readonly string[], ranked: readonly Hit[], protect = PROTECTED_ROWS): Hit[] {
  const byKey = new Map(ranked.map((h) => [h.key, h]));
  const frozenSet = new Set(frozen);
  const out: Hit[] = [];
  for (const k of frozen) {
    const h = byKey.get(k);
    if (h) out.push(h);
  }
  for (const h of ranked) {
    if (frozenSet.has(h.key)) continue;
    let at = out.length;
    for (let i = protect; i < out.length; i++) {
      if ((out[i] as Hit).score < h.score) {
        at = i;
        break;
      }
    }
    out.splice(at, 0, h);
  }
  return out;
}

// Spotify's order among its songs: the first gets this much, the n-th SPOTIFY_BONUS / n. Breaks ties
// and near-ties in Spotify's (popularity-aware) order but never lifts a penalized or weak match.
const SPOTIFY_BONUS = 10;
// YT Music matched a lyrics-like query on words in the song itself: its top songs get about a
// title match's worth, the first most.
const LYRIC_BONUS = 60;

/**
 * Score added per track id for what the upstream already knows: Spotify-first results
 * (`data.spotify`) rank their songs by `data.songs` order; `lyricKeys` (`relevantResults`) are
 * YT Music's picks for a lyrics query.
 */
export function upstreamBonus(data: SearchResults, lyricKeys: readonly string[] = []): Map<string, number> {
  const bonus = new Map<string, number>();
  if (data.spotify) data.songs.forEach((t, i) => bonus.set(t.id, SPOTIFY_BONUS / (i + 1)));
  lyricKeys.forEach((k, i) => bonus.set(k, (bonus.get(k) ?? 0) + LYRIC_BONUS - 10 * i));
  return bonus;
}

// ------------------------------------------------------------------ inputs

/** Tag every track with the list it came from, in priority order. */
export function collectSongs(data: SearchResults, soundcloud?: SoundCloudResults, youtube?: readonly Track[]): { track: Track; origin: Origin }[] {
  return [
    ...data.songs.map((track) => ({ track, origin: 'ytm-song' as const })),
    ...(soundcloud?.tracks ?? []).map((track) => ({ track, origin: 'soundcloud' as const })),
    ...data.youtube.map((track) => ({ track, origin: 'ytm-video' as const })),
    ...(youtube ?? []).map((track) => ({ track, origin: 'youtube' as const })),
  ];
}

// ------------------------------------------------------------------ relevance cutoff

/** Words too common to show a result is about the query (unless the query is only these). */
const STOP = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'at', 'is', 'it', 'i', 'im', 'me', 'my', 'you', 'your', 'we', 'our',
  'be', 'this', 'that', 'or', 'for', 'so', 'no', 'do', 'de', 'la', 'el', 'le', 'les', 'y', 'e', 'o',
]);
const LATIN_WORD = /^[\p{Script=Latin}\p{N}]+$/u;
const DIGITS = /^\p{N}+$/u;
/** On `normalize`d text: a letter from any script but Latin. */
const HAS_OTHER = /[^\p{Script=Latin}\p{N}\s]/u;
/** YT Music's top songs and videos a lyrics-like query keeps without any word in common. */
const LYRIC_DEPTH = 3;

/** Edit distance counting a swap of neighbours as one edit ("kayne"); gives up (max + 1) past `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (before[j - 2] as number) + 1);
      cur.push(v);
      best = Math.min(best, v);
    }
    if (best > max) return max + 1;
    before = prev;
    prev = cur;
  }
  return prev[b.length] as number;
}

/** Query word `q` matches text word `w`: equal, a typed prefix either way, or a near spelling ("kanyee"). */
function wordMatch(q: string, w: string, prefix = true): boolean {
  if (q === w) return true;
  if (prefix && q.length >= 3 && w.startsWith(q)) return true;
  if (prefix && w.length >= 4 && q.startsWith(w)) return true;
  const max = q.length >= 8 ? 2 : q.length >= 5 ? 1 : 0;
  return max > 0 && editDistance(q, w, max) <= max;
}

/**
 * Does the text (title, artist, album...) share a meaningful word with the query? Words match
 * loosely (`wordMatch`), or run together ("jcole", unspaced CJK). A non-Latin query word against
 * text with no non-Latin letters (a Japanese query, a romanized credit) cannot be judged: when no
 * query word can be, the result stays. Latin words are always judged: filler uploads titled in
 * other scripts would otherwise pass any Latin query.
 */
export function relevant(query: string, ...texts: (string | null | undefined)[]): boolean {
  const q = tokens(query);
  const strong = q.filter((w) => !STOP.has(w));
  const want = strong.length > 0 ? strong : q;
  if (want.length === 0) return true;
  const text = normalize(texts.filter(Boolean).join(' '));
  const words = text.split(' ').filter(Boolean);
  // Neighbouring words joined, matched whole: "jayz" is "JAY-Z", "acdc" is "AC/DC".
  const pairs = words.slice(1).map((w, i) => `${words[i]}${w}`);
  const joined = text.replace(/ /g, '');
  const hasOther = HAS_OTHER.test(text);
  let judged = false;
  for (const w of want) {
    const latin = LATIN_WORD.test(w);
    if (!latin && !hasOther) continue;
    judged = true;
    if (words.some((x) => wordMatch(w, x)) || pairs.some((x) => wordMatch(w, x, false))) return true;
    if ((latin ? w.length >= 5 : w.length >= 2) && joined.includes(w)) return true;
  }
  return !judged;
}

/** Three or more real-looking words: YT Music may have matched them in a song's lyrics. */
export function lyricLike(query: string): boolean {
  const q = tokens(query).filter((w) => !DIGITS.test(w));
  return q.length >= 3 && q.every((w) => !LATIN_WORD.test(w) || /[aeiouy]/.test(w));
}

const trackRelevant = (query: string, t: Track) => relevant(query, t.title, t.artist, t.originalTitle, t.album);
const listRelevant = (query: string, p: YtPlaylistSummary) => relevant(query, p.title, p.author);

/**
 * The artist YT Music resolved the query to in two separate searches: its top result and the first
 * hit of its artist search. Stage names and aliases the text cannot show ("ye" is Kanye West) are
 * trusted this way; gibberish never gets both to agree.
 */
function resolvedArtist(data: SearchResults): ArtistSummary | null {
  const top = data.top?.type === 'artist' ? data.top.artist : null;
  return top && data.artists[0]?.browseId === top.browseId ? top : null;
}

/** `credits` (an artist field, "A, B & C") names the artist `name`. */
function credits(credit: string, name: string): boolean {
  const want = tokens(name).join(' ');
  return !!want && artistTokenSets(credit).some((a) => a.join(' ') === want);
}

function topRelevant(query: string, top: TopResult, kept: ReadonlySet<string>, resolved: ArtistSummary | null): boolean {
  switch (top.type) {
    case 'track':
      return kept.has(top.track.id) || trackRelevant(query, top.track);
    case 'album':
      return relevant(query, top.album.title, top.album.artist);
    case 'artist':
      return top.artist.browseId === resolved?.browseId || relevant(query, top.artist.name);
    case 'playlist':
      return listRelevant(query, top.playlist);
  }
}

/**
 * The YT Music / Spotify results without rows that have nothing to do with the query (a gibberish
 * query gets popular filler back). A lyrics-like query keeps YT Music's top few songs and videos
 * even with no word in common; their ids come back as `lyricKeys`, best first.
 */
export function relevantResults(data: SearchResults): { data: SearchResults; lyricKeys: string[] } {
  const q = data.query;
  const lyric = lyricLike(q);
  const lyricKeys: string[] = [];
  const resolved = resolvedArtist(data);
  const byResolved = (credit: string) => !!resolved && credits(credit, resolved.name);
  // Depth counts YT Music's own rows only: Spotify-first merges list Spotify's rows ahead of them.
  const keepFrom = (list: Track[], catalog: boolean) => {
    let depth = 0;
    return list.filter((t) => {
      if (t.source === 'spotify') return trackRelevant(q, t) || byResolved(t.artist);
      depth += 1;
      if (trackRelevant(q, t) || byResolved(t.artist)) return true;
      // YT Music matched a Latin query to a song credited only in another script ("yoasobi" ->
      // YOASOBIの曲 by ヨアソビ): the romanized name it matched isn't in our text, so trust its song rows.
      if (catalog && !/[a-z]/i.test(`${t.title} ${t.artist}`)) return true;
      if (!lyric || depth > LYRIC_DEPTH) return false;
      lyricKeys.push(t.id);
      return true;
    });
  };
  const songs = keepFrom(data.songs, true);
  const youtube = keepFrom(data.youtube, false);
  const kept = new Set([...songs, ...youtube].map((t) => t.id));
  return {
    data: {
      ...data,
      top: data.top && topRelevant(q, data.top, kept, resolved) ? data.top : null,
      songs,
      youtube,
      artists: data.artists.filter((a) => a.browseId === resolved?.browseId || relevant(q, a.name)),
      albums: data.albums.filter((a) => relevant(q, a.title, a.artist) || byResolved(a.artist)),
      playlists: data.playlists.filter((p) => listRelevant(q, p)),
    },
    lyricKeys,
  };
}

/** SoundCloud results that share a meaningful word with the query. */
export function relevantSoundcloud(query: string, sc: SoundCloudResults): SoundCloudResults {
  return { tracks: relevantTracks(query, sc.tracks), sets: sc.sets.filter((p) => listRelevant(query, p)) };
}

/** Tracks that share a meaningful word with the query. */
export function relevantTracks(query: string, tracks: readonly Track[]): Track[] {
  return tracks.filter((t) => trackRelevant(query, t));
}

// ------------------------------------------------------------------ top result

/** The big card: YT Music's artist pick, a strongly matching collection, or the best song. */
export type TopPick = { kind: 'result'; top: TopResult } | { kind: 'song'; hit: Hit };

/** A collection must match this exactly (title answers the query, every query word accounted for). */
function strongCollection(q: readonly string[], title: string, owner: string): number | null {
  const m = matchText(q, title, owner);
  return m.title === 1 && m.coverage === 1 ? base(m) : null;
}

/** Bonus a strong collection gets over a song with the same text match (the song's source prior). */
const COLLECTION_EDGE = 6;

/** What `pickTop` knows of the user's taste: an artist's affinity and the taste part of each song's bonus. */
export interface TopTaste {
  affinity: (artist: ArtistSummary) => number;
  /** `tasteBonus` alone (no upstream bonus), per track id. */
  bonus: ReadonlyMap<string, number>;
}

/** Taste bonus the best song needs to take the card from an artist the user never plays. */
const TOP_CARD_TASTE = 10;

export function pickTop(
  query: string,
  data: SearchResults,
  songs: readonly Hit[],
  sets: readonly YtPlaylistSummary[] = [],
  taste?: TopTaste,
): TopPick | null {
  if (data.top?.type === 'artist') {
    // An artist the user never plays, not what they typed, under a song of theirs that matches: the song is the answer.
    const best = songs[0];
    const takeover = !!taste && !!best
      && taste.affinity(data.top.artist) === 0
      && normalize(query) !== normalize(data.top.artist.name)
      && (taste.bonus.get(best.key) ?? 0) >= TOP_CARD_TASTE;
    return takeover && best ? { kind: 'song', hit: best } : { kind: 'result', top: data.top };
  }
  const q = tokens(query);
  let best: { top: TopResult; score: number } | null = null;
  const consider = (top: TopResult, title: string, owner: string) => {
    const s = strongCollection(q, title, owner);
    if (s !== null && (!best || s + COLLECTION_EDGE > best.score)) best = { top, score: s + COLLECTION_EDGE };
  };
  const albums: AlbumSummary[] = data.top?.type === 'album' ? [data.top.album, ...data.albums] : data.albums;
  // A single is the song itself: the song row plays it directly, so it never takes the card.
  for (const album of albums) if (album.kind !== 'single') consider({ type: 'album', album }, album.title, album.artist);
  const playlists = data.top?.type === 'playlist' ? [data.top.playlist, ...data.playlists] : data.playlists;
  for (const playlist of [...playlists, ...sets]) consider({ type: 'playlist', playlist }, playlist.title, playlist.author ?? '');
  const song = songs[0];
  const found = best as { top: TopResult; score: number } | null;
  // Spotify results: an album whose title track is the best song is the bigger answer ("4 your eyez only").
  const titleTrack = !!data.spotify && !!song && found?.top.type === 'album' && coreTitle(song.track.title) === coreTitle(found.top.album.title);
  if (found && (!song || found.score > song.score || titleTrack)) return { kind: 'result', top: found.top };
  if (song) return { kind: 'song', hit: song };
  return data.top ? { kind: 'result', top: data.top } : null;
}

// ------------------------------------------------------------------ taste (personal ranking)

// Every constant below is tuned against scripts/taste.test.ts; the total stays well under
// JUNK_PENALTY so a slowed / karaoke / junk copy by a top artist still sinks.

/** Bonus for the user's top artist (weight 1); scales linearly with the artist's weight. */
const ARTIST_MAX = 20;
/** Bonus for a song whose artists' genres fully match the user's genres (summed weights, capped at 1). */
const GENRE_MAX = 7;
/** Genres count only for artists the user barely plays: a known artist's own weight already says it. */
const GENRE_GATE = 0.2;
/** Plays bonus: PLAYS_SCALE * log2(1 + plays), at most PLAYS_MAX (about 11 plays reach it). */
const PLAYS_SCALE = 4;
const PLAYS_MAX = 14;
/** A liked song. */
const LIKED_BONUS = 4;
/** An unreleased row only arrives because a top artist recorded it and its title matched. */
const UNRELEASED_BONUS = 8;
/** The query names an artist: songs by anyone else keep this share of their taste bonus. */
const NAMED_DAMPEN = 0.3;
/** Most taste bonus one track gets. */
const TASTE_CAP = 30;
/** Albums and artists at or above this affinity move ahead of the rest of their section. */
export const SHELF_AFFINITY = 0.15;

/** One name key, the same on both sides of every taste lookup ("A$AP Rocky" -> "asap rocky"). */
export function nameKey(name: string): string {
  return tokens(name).join(' ');
}

const CREDIT_SEP = /(\s*(?:,|;|&|\/|\+|\bx\b|\band\b|\bwith\b|\bfeat\.?|\bft\.?|\bfeaturing\b)\s*)/i;
const CHANNEL_SUFFIX = /\s+-\s+topic$/i;
/** Credited names joined across separators: "Tyler, The Creator" and "Earth, Wind & Fire" stay whole. */
const MAX_SPAN = 4;

/**
 * Name keys a credit string may stand for: the whole credit, each credited name, and runs of
 * neighbouring names ("Tyler, The Creator & Kali Uchis" -> "tyler the creator", "kali uchis", ...).
 */
export function creditKeys(credit: string): string[] {
  const parts = credit.replace(CHANNEL_SUFFIX, '').split(CREDIT_SEP);
  const keys = new Set<string>();
  // `parts` alternates name, separator, name...: a run from name i to name j keeps its separators.
  for (let i = 0; i < parts.length; i += 2) {
    let raw = '';
    for (let j = i; j < parts.length && j <= i + 2 * (MAX_SPAN - 1); j += 2) {
      raw += (j > i ? (parts[j - 1] as string) : '') + (parts[j] as string);
      const k = nameKey(raw);
      if (k) keys.add(k);
    }
  }
  const whole = nameKey(credit.replace(CHANNEL_SUFFIX, ''));
  if (whole) keys.add(whole);
  return [...keys];
}

interface TasteIndex {
  byName: Map<string, number>;
  byId: Map<string, number>;
  genres: Map<string, number>;
}

const clamp01 = (w: number) => (Number.isFinite(w) ? Math.min(1, Math.max(0, w)) : 0);
const tasteIndexes = new WeakMap<TasteProfile, TasteIndex>();

function tasteIndex(taste: TasteProfile): TasteIndex {
  let ix = tasteIndexes.get(taste);
  if (ix) return ix;
  const put = (m: Map<string, number>, k: string, w: number) => {
    if (k) m.set(k, Math.max(m.get(k) ?? 0, clamp01(w)));
  };
  ix = { byName: new Map(), byId: new Map(), genres: new Map() };
  for (const a of taste.artists ?? []) {
    put(ix.byName, nameKey(a.name), a.weight);
    if (a.artistId) put(ix.byId, a.artistId, a.weight);
  }
  for (const g of taste.genres ?? []) put(ix.genres, nameKey(g.name), g.weight);
  tasteIndexes.set(taste, ix);
  return ix;
}

/** True when the profile has anything to rank with. */
export function hasTaste(taste: TasteProfile | null | undefined): taste is TasteProfile {
  return !!taste && ((taste.artists?.length ?? 0) > 0 || (taste.genres?.length ?? 0) > 0);
}

/** 0..1: the heaviest taste weight among the credited artists (whole-name match, or the same artist id). */
export function artistAffinity(taste: TasteProfile | null | undefined, credit: string, artistId?: string | null): number {
  if (!hasTaste(taste)) return 0;
  const ix = tasteIndex(taste);
  let best = artistId ? (ix.byId.get(artistId) ?? 0) : 0;
  for (const k of creditKeys(credit)) best = Math.max(best, ix.byName.get(k) ?? 0);
  return best;
}

const genreIndexes = new WeakMap<Record<string, string[]>, Map<string, string[]>>();

function genreIndex(artistGenres: Record<string, string[]>): Map<string, string[]> {
  let ix = genreIndexes.get(artistGenres);
  if (ix) return ix;
  ix = new Map();
  for (const [name, genres] of Object.entries(artistGenres)) {
    const k = nameKey(name);
    if (k && Array.isArray(genres)) ix.set(k, [...new Set(genres.map(nameKey).filter(Boolean))]);
  }
  genreIndexes.set(artistGenres, ix);
  return ix;
}

/** 0..1: for the best-matching credited artist, the user's summed weights of that artist's genres. */
export function genreAffinity(taste: TasteProfile | null | undefined, credit: string, artistGenres?: Record<string, string[]>): number {
  if (!hasTaste(taste) || !artistGenres) return 0;
  const tix = tasteIndex(taste);
  const gix = genreIndex(artistGenres);
  let best = 0;
  for (const k of creditKeys(credit)) {
    const genres = gix.get(k);
    if (!genres) continue;
    best = Math.max(best, Math.min(1, genres.reduce((s, g) => s + (tix.genres.get(g) ?? 0), 0)));
  }
  return best;
}

const playBonus = (h: PersonalHit) =>
  Math.min(PLAYS_MAX, PLAYS_SCALE * Math.log2(1 + Math.max(0, h.plays || 0))) + (h.liked ? LIKED_BONUS : 0);

export interface TasteInput {
  taste?: TasteProfile | null;
  /** The user's own matches (`/api/search/personal`) and unreleased matches (`/api/search/unreleased`). */
  hits?: readonly PersonalHit[];
  /** `SearchResults.artistGenres`. */
  artistGenres?: Record<string, string[]>;
}

/**
 * Score added per track id for what the user listens to: their artists, their genres (for artists
 * they barely play), their plays and likes of this song, and unreleased songs by their top artists.
 * Summed with `upstreamBonus` into `rankSongs`' `bonus`. Empty without a profile or hits.
 */
export function tasteBonus(query: string, items: readonly { track: Track; origin: Origin }[], input: TasteInput): Map<string, number> {
  const out = new Map<string, number>();
  const taste = hasTaste(input.taste) ? input.taste : null;
  const hits = input.hits ?? [];
  if (!taste && hits.length === 0) return out;
  const named = namedArtists(tokens(query), items);
  const unreleased = new Set(hits.filter((h) => h.origin === 'unreleased').map((h) => h.track.id));
  for (const { track } of items) {
    if (out.has(track.id)) continue;
    let b = 0;
    const aff = artistAffinity(taste, track.artist, track.artistId);
    b += ARTIST_MAX * aff;
    if (aff < GENRE_GATE) b += GENRE_MAX * genreAffinity(taste, track.artist, input.artistGenres);
    let played = 0;
    for (const h of hits) if (h.track.id === track.id || sameSong(h.track, track)) played = Math.max(played, playBonus(h));
    b += played;
    if (unreleased.has(track.id)) b += UNRELEASED_BONUS;
    b = Math.min(TASTE_CAP, b);
    if (named.length > 0) {
      const credited = artistTokenSets(track.artist).map((a) => a.join(' '));
      if (!named.some((n) => credited.includes(n.join(' ')))) b *= NAMED_DAMPEN;
    }
    if (b > 0) out.set(track.id, b);
  }
  return out;
}

/** `upstream` plus `taste`; `upstream` itself when there is no taste bonus, so nothing changes without a profile. */
export function combineBonus(upstream: Map<string, number> | undefined, taste: ReadonlyMap<string, number>): Map<string, number> | undefined {
  if (taste.size === 0) return upstream;
  const out = new Map(upstream);
  for (const [k, v] of taste) out.set(k, (out.get(k) ?? 0) + v);
  return out;
}

/** The list a personal track ranks as: catalog sources as YT Music songs, SoundCloud as SoundCloud, the rest as YouTube. */
export function personalOrigin(track: Track): Origin {
  switch (track.source) {
    case 'ytmusic':
    case 'spotify':
    case 'itunes':
      return 'ytm-song';
    case 'soundcloud':
      return 'soundcloud';
    default:
      return 'youtube';
  }
}

/** Hits whose track shares a meaningful word with the query (same cutoff as every other row). */
export function relevantHits(query: string, res: PersonalSearchResults | undefined): PersonalHit[] {
  return (res?.tracks ?? []).filter((h) => !!h?.track && trackRelevant(query, h.track));
}

/** `items` plus the hits' tracks (ids already present are left to the catalog copy). */
export function withPersonal(
  items: readonly { track: Track; origin: Origin }[],
  hits: readonly PersonalHit[],
): { track: Track; origin: Origin }[] {
  if (hits.length === 0) return items.slice();
  const ids = new Set(items.map((i) => i.track.id));
  const out = items.slice();
  for (const h of hits) {
    if (ids.has(h.track.id)) continue;
    ids.add(h.track.id);
    out.push({ track: h.track, origin: personalOrigin(h.track) });
  }
  return out;
}

/**
 * Stable re-sort of an album or artist section: entries by an artist the user plays (affinity
 * at least `SHELF_AFFINITY`) move ahead, relevance order kept otherwise. The same array when
 * nothing moves.
 */
export function byAffinity<T>(list: T[], affinity: (x: T) => number): T[] {
  const liked = list.map((x) => affinity(x) >= SHELF_AFFINITY);
  if (!liked.some(Boolean) || liked.every(Boolean)) return list;
  const firstOther = liked.indexOf(false);
  if (liked.lastIndexOf(true) < firstOther) return list;
  return [...list.filter((_, i) => liked[i]), ...list.filter((_, i) => !liked[i])];
}
