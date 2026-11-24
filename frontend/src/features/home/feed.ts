import type { QueryClient } from '@tanstack/react-query';
import { qk } from '../../api/queries';
import type { ArtistPage, HistoryEntry, Mixtape, PlaylistSummary, SearchResults, TopResult } from '../../api/types';
import { mixtapeKey } from '../mixtape/api';
import { albumIdentity, primaryArtist } from './artistName';
import { entityRoute } from './entity';
import type { Entity, EntityKind } from './entity';
import type { Visit } from './visits';

const DAY = 24 * 3600 * 1000;
const WEIGHT = { play: 1, visit: 1.5, search: 1 } as const;

export interface HomeItem extends Entity {
  key: string;
  score: number;
  /** Most recent play or visit; 0 when only searched. */
  lastAt: number;
  plays: number;
  /** User playlists: the live summary, for the mosaic art and current name. */
  playlist?: PlaylistSummary;
}

/** Frequency (log, so one album on repeat doesn't swamp everything) plus a recency boost halving weekly. */
function signalScore(count: number, lastAt: number, weight: number, now: number): number {
  const ageDays = Math.max(0, (now - lastAt) / DAY);
  return weight * (Math.log2(1 + count) + 2 * 0.5 ** (ageDays / 7));
}

function parseTime(s: string): number {
  const t = Date.parse(s.includes('T') ? s : s.replace(' ', 'T'));
  return Number.isNaN(t) ? 0 : t;
}


function fromTop(top: TopResult | null): Entity | null {
  switch (top?.type) {
    case 'album': {
      const a = top.album;
      return { kind: a.kind === 'playlist' ? 'ytplaylist' : 'album', id: a.browseId, title: a.title, subtitle: a.artist, artworkUrl: a.artworkUrl };
    }
    case 'artist':
      return { kind: 'artist', id: top.artist.browseId, title: top.artist.name, artworkUrl: top.artist.artworkUrl };
    case 'playlist': {
      const p = top.playlist;
      return { kind: 'ytplaylist', id: p.playlistId, title: p.title, subtitle: p.author, artworkUrl: p.artworkUrl };
    }
    default:
      return null; // a song, or nothing: songs stay off home
  }
}

// Recent searches are bare query strings; what each one found lives only in the (unpersisted) query
// cache, so the collections found are remembered here to survive a reload.
const HITS_KEY = 'bootleg-home-search-hits';
const HITS_MAX = 40;
type Hits = Record<string, Entity>;

function readHits(): Hits {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HITS_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Hits) : {};
  } catch {
    return {};
  }
}

const norm = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Collections behind recent searches, newest first. Reads the search cache only (no requests): a term
 * whose top result is an artist, album or playlist counts; songs are ignored. Falls back to a remembered
 * hit, then to a collection already known from plays or visits with exactly that name.
 */
export function searchEntities(terms: string[], qc: QueryClient, known: Entity[]): Entity[] {
  const hits = readHits();
  let changed = false;
  const out: Entity[] = [];
  for (const raw of terms) {
    const term = raw.trim();
    const k = term.toLowerCase();
    const cached = qc.getQueryData<SearchResults>(qk.search(term));
    let e: Entity | null | undefined = cached ? fromTop(cached.top) : undefined;
    if (e && hits[k]?.id !== e.id) {
      hits[k] = e;
      changed = true;
    }
    e ??= hits[k] ?? known.find((x) => norm(x.title) === norm(term));
    if (e) out.push(e);
  }
  if (changed) {
    const keep = new Set(terms.map((t) => t.trim().toLowerCase()));
    const pruned = Object.fromEntries(Object.entries(hits).filter(([q]) => keep.has(q)).slice(0, HITS_MAX));
    try {
      localStorage.setItem(HITS_KEY, JSON.stringify(pruned));
    } catch {
      // Storage blocked: hits last for this session only.
    }
  }
  return out;
}

interface Plays {
  entity: Entity;
  count: number;
  lastAt: number;
}

/** The user or YouTube playlist a live play was started from, if any. */
function playlistContext(h: HistoryEntry): Entity | null {
  const m = /^\/(playlist|ytplaylist)\/([^/?#]+)$/.exec(h.contextRoute ?? '');
  if (!m?.[1] || !m[2]) return null;
  let id = m[2];
  try {
    id = decodeURIComponent(id);
  } catch {
    // Malformed escape: keep the raw id.
  }
  const kind = m[1] === 'playlist' ? 'playlist' : 'ytplaylist';
  return { kind, id, title: h.contextLabel || 'Playlist', artworkUrl: kind === 'ytplaylist' ? h.track.artworkUrl : null };
}

/** Albums, mixtapes, playlists and artists behind the play history. */
export function playedEntities(history: HistoryEntry[], qc: QueryClient, now = Date.now()): Plays[] {
  const map = new Map<string, Plays>();
  const bump = (entity: Entity, at: number) => {
    const key = entityRoute(entity);
    const prev = map.get(key);
    if (prev) {
      prev.count += 1;
      prev.lastAt = Math.max(prev.lastAt, at);
    } else map.set(key, { entity, count: 1, lastAt: at });
  };
  history.forEach((h, i) => {
    const t = h.track;
    // Unknown timestamps keep history order: newest first, a minute apart.
    const at = parseTime(h.playedAt) || now - i * 60_000;
    const parent = t.parentVideoId ?? (t.id.includes('@') ? t.id.slice(0, t.id.indexOf('@')) : null);
    const list = playlistContext(h);
    // Played from a playlist: the playlist gets the credit, not each song's album.
    if (list) bump(list, at);
    else if (parent) {
      // Segments carry the song title, not the tape's: only the cached mixtape knows it.
      const m = qc.getQueryData<Mixtape>(mixtapeKey(parent));
      if (m) bump({ kind: 'mixtape', id: parent, title: m.title, subtitle: m.artist, artworkUrl: m.artworkUrl ?? t.artworkUrl }, at);
    }
    // The cached artist page knows the real name; the credit line alone can only be split by rule.
    const page = t.artistId ? qc.getQueryData<ArtistPage>(qk.artist(t.artistId)) : undefined;
    const artist = primaryArtist(t.artist, page?.name);
    if (!list && !parent && t.albumId) {
      bump({ kind: 'album', id: t.albumId, title: t.album ?? t.title, subtitle: artist, artworkUrl: t.artworkUrl }, at);
    }
    if (t.artistId) {
      // Never the song's album art: an artist shows its own picture or the initials placeholder.
      bump({ kind: 'artist', id: t.artistId, title: artist, artworkUrl: page?.artworkUrl ?? null }, at);
    }
  });
  return [...map.values()];
}

export interface FeedInput {
  plays: Plays[];
  visits: Visit[];
  searched: Entity[];
  playlists: PlaylistSummary[];
  now?: number;
}

/** Every signal merged into one scored item per collection. Visits name things best, then search, then plays. */
export function scoreItems({ plays, visits, searched, playlists, now = Date.now() }: FeedInput): Map<string, HomeItem> {
  const items = new Map<string, HomeItem>();
  const add = (e: Entity, score: number, lastAt: number, playCount: number) => {
    const key = entityRoute(e);
    const prev = items.get(key);
    if (prev) {
      prev.score += score;
      prev.lastAt = Math.max(prev.lastAt, lastAt);
      prev.plays += playCount;
      prev.subtitle ??= e.subtitle;
      prev.artworkUrl ??= e.artworkUrl;
    } else items.set(key, { ...e, key, score, lastAt, plays: playCount });
  };
  for (const v of visits) add(v, signalScore(v.count, v.lastAt, WEIGHT.visit, now), v.lastAt, 0);
  // No timestamps on searches: rank stands in for age, one day per step.
  searched.forEach((e, i) => add(e, signalScore(1, now - i * DAY, WEIGHT.search, now), 0, 0));
  for (const p of plays) add(p.entity, signalScore(p.count, p.lastAt, WEIGHT.play, now), p.lastAt, p.count);

  // User playlists: show the live name and art; drop deleted ones.
  const byId = new Map(playlists.map((p) => [String(p.id), p]));
  for (const [key, item] of items) {
    if (item.kind !== 'playlist') continue;
    const p = byId.get(item.id);
    if (p) Object.assign(item, { playlist: p, title: p.name });
    else items.delete(key);
  }

  // One artist can arrive under several ids (a search hit on a fan or topic channel, a feature
  // credit): keep the strongest entry per name and fold the others' signals into it.
  const artistByName = new Map<string, HomeItem>();
  for (const item of [...items.values()].filter((i) => i.kind === 'artist').sort((a, b) => b.score - a.score)) {
    const name = item.title.trim().toLowerCase();
    const keep = artistByName.get(name);
    if (!keep) {
      artistByName.set(name, item);
      continue;
    }
    keep.score += item.score;
    keep.lastAt = Math.max(keep.lastAt, item.lastAt);
    keep.plays += item.plays;
    keep.artworkUrl ??= item.artworkUrl;
    items.delete(item.key);
  }

  // Likewise one album under several ids (an edition, a re-upload): merge by title and first artist.
  const albumByName = new Map<string, HomeItem>();
  for (const item of [...items.values()].filter((i) => i.kind === 'album').sort((a, b) => b.score - a.score)) {
    const name = albumIdentity(item.title, item.subtitle);
    if (!name) continue;
    const keep = albumByName.get(name);
    if (!keep) {
      albumByName.set(name, item);
      continue;
    }
    keep.score += item.score;
    keep.lastAt = Math.max(keep.lastAt, item.lastAt);
    keep.plays += item.plays;
    keep.artworkUrl ??= item.artworkUrl;
    items.delete(item.key);
  }
  return items;
}

const byScore = (a: HomeItem, b: HomeItem) => b.score - a.score;
const COLLECTION: ReadonlySet<EntityKind> = new Set(['album', 'mixtape', 'playlist', 'ytplaylist']);

/** Highest scores, at most `perKind` of artists and of collections, so the grid stays a mix. */
export function quickMix(items: HomeItem[], count: number, perKind: number): HomeItem[] {
  const out: HomeItem[] = [];
  const used = { artist: 0, collection: 0 };
  const sorted = [...items].sort(byScore);
  for (const it of sorted) {
    const group = it.kind === 'artist' ? 'artist' : 'collection';
    if (used[group] >= perKind) continue;
    used[group] += 1;
    out.push(it);
    if (out.length === count) return out;
  }
  // One kind ran out: fill with whatever is left.
  for (const it of sorted) {
    if (out.length === count) break;
    if (!out.includes(it)) out.push(it);
  }
  return out;
}

export function recentCollections(items: HomeItem[]): HomeItem[] {
  return items.filter((i) => COLLECTION.has(i.kind) && i.lastAt > 0).sort((a, b) => b.lastAt - a.lastAt || byScore(a, b));
}

export function topArtists(items: HomeItem[]): HomeItem[] {
  return items.filter((i) => i.kind === 'artist' && i.plays > 0).sort((a, b) => b.plays - a.plays || byScore(a, b));
}

/** Drop what an earlier section already shows, unless that leaves the shelf nearly empty. */
export function preferUnseen(list: HomeItem[], seen: ReadonlySet<string>, min = 4): HomeItem[] {
  const fresh = list.filter((i) => !seen.has(i.key));
  return fresh.length >= Math.min(min, list.length) ? fresh : list;
}

const RECENT_HERO_MS = 2 * DAY;

/**
 * The one collection the home hero features: what was just played or opened (last two days),
 * else the best-scored collection, else the top artist. Null for an account with no signals.
 */
export function pickHero(items: HomeItem[], now = Date.now()): HomeItem | null {
  const collections = items.filter((i) => COLLECTION.has(i.kind));
  const latest = recentCollections(collections)[0];
  if (latest && now - latest.lastAt < RECENT_HERO_MS) return latest;
  return [...collections].sort(byScore)[0] ?? [...items].sort(byScore)[0] ?? null;
}

/** A HomeItem for an entity that comes from outside the scored feed (releases, rediscover). */
export function asItem(e: Entity, lastAt = 0, plays = 0): HomeItem {
  return { ...e, key: entityRoute(e), score: 0, lastAt, plays };
}
