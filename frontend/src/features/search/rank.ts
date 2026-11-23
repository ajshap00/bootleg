/**
 * Pure relevance ranking for the unified search results: scores tracks from every source against
 * the query, collapses cross-source copies of the same song, picks the top result, and keeps a
 * frozen order stable while late sources arrive. No React, no DOM; `scripts/rank.test.ts` runs it.
 *
 * Ported in spirit from backend/app/spotify_match.py and titles.py. Regexes avoid lookbehind
 * (older iOS Safari throws on it at module load) and run on `normalize`d text, where `\b` is safe.
 */
import type { AlbumSummary, SearchResults, SoundCloudResults, TopResult, Track, YtPlaylistSummary } from '../../api/types';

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
};
/** Qualifiers that never change which recording it is ("Radio Edit", "Original Mix"). */
const NEUTRAL = /\b(?:radio edit|original mix|single version|album version|(?:\d{4} )?remaster(?:ed)?(?: version)?(?: \d{4})?)\b/g;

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
];
const COVER_ACT = /karaoke|tribute|cover|string quartet|lullaby|music box|hit crew|8d|nightcore/;
const LYRIC_SCREEN = /\blyrics?\b/;
/** Same-song versions that are fine but rank under the studio cut unless asked for. */
const MILD: { flag: string; ask: RegExp }[] = [
  { flag: 'live', ask: /\blive\b/ },
  { flag: 'remix', ask: /remix|mix\b|edit\b/ },
  { flag: 'acoustic', ask: /acoustic|stripped/ },
];

// ------------------------------------------------------------------ scoring

const PRIOR: Record<Origin, number> = { 'ytm-song': 6, 'ytm-video': 3, soundcloud: 2, youtube: 0 };
const SC_OFFICIAL_PRIOR = 4;
// Larger than an artist-plus-title match is worth over an artist-only one, so junk sinks below real songs.
const JUNK_PENALTY = 45;
const MILD_PENALTY = 6;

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
    const hit = j.id === 'lyrics' ? LYRIC_SCREEN.test(normalize(track.originalTitle)) : j.hit.test(rawNorm);
    const coverAct = j.id === 'cover' && (flags.has('cover') || COVER_ACT.test(artistNorm));
    // A lyric video is the song with words on screen: worth a small nudge only.
    if (hit || coverAct) score -= j.id === 'lyrics' ? 4 : JUNK_PENALTY;
  }
  for (const v of MILD) if (flags.has(v.flag) && !v.ask.test(nq)) score -= MILD_PENALTY;
  return score;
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
 * best score among its copies. Keys in `pinned` (rows already on screen) always keep their row,
 * so a late better copy never replaces what the user sees.
 */
export function rankSongs(query: string, items: readonly { track: Track; origin: Origin }[], pinned?: ReadonlySet<string>): Hit[] {
  const hits: Hit[] = items.map((i) => ({ ...i, key: i.track.id, score: scoreTrack(query, i.track, i.origin) }));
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
  return items
    .filter((i) => (seen.has(i.track.id) ? false : (seen.add(i.track.id), true)))
    .map((i) => ({ ...i, key: i.track.id, score: scoreTrack(query, i.track, i.origin) }))
    .sort((a, b) => b.score - a.score);
}

// ------------------------------------------------------------------ stable order

/** Rows this close to the top never move once frozen (about one phone screen). */
export const PROTECTED_ROWS = 10;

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

/**
 * Spotify ordered the official songs (`data.spotify`): official rows keep the slots relevance gave
 * them among unofficial rows, but fill those slots in the server's order.
 */
export function serverOrder(hits: readonly Hit[], order: readonly Track[]): Hit[] {
  const index = new Map(order.map((t, i) => [t.id, i]));
  const rank = (h: Hit) => index.get(h.key) ?? order.length;
  const slots: number[] = [];
  hits.forEach((h, i) => {
    if (h.origin === 'ytm-song' && index.has(h.key)) slots.push(i);
  });
  const official = slots.map((i) => hits[i] as Hit).sort((a, b) => rank(a) - rank(b));
  const out = hits.slice();
  slots.forEach((slot, j) => {
    out[slot] = official[j] as Hit;
  });
  return out;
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

export function pickTop(
  query: string,
  data: SearchResults,
  songs: readonly Hit[],
  sets: readonly YtPlaylistSummary[] = [],
): TopPick | null {
  if (data.top?.type === 'artist') return { kind: 'result', top: data.top };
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
