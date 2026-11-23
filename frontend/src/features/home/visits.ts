import { useEffect } from 'react';
import type { AlbumPage } from '../../api/types';
import { entityRoute } from './entity';
import type { Entity } from './entity';

const KEY = 'bootleg-home-visits';
const MAX = 100;
/** Reopening within this window is the same visit, so refetches and re-renders never inflate the count. */
const SAME_VISIT_MS = 30 * 60_000;

export interface Visit extends Entity {
  count: number;
  lastAt: number;
}

export function readVisits(): Visit[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as Visit[]) : [];
  } catch {
    return [];
  }
}

function recordVisit(e: Entity, now = Date.now()): void {
  const list = readVisits();
  const key = entityRoute(e);
  const prev = list.find((v) => entityRoute(v) === key);
  const fresh = !prev || now - prev.lastAt > SAME_VISIT_MS;
  const next: Visit = { ...e, count: (prev?.count ?? 0) + (fresh ? 1 : 0), lastAt: now };
  try {
    localStorage.setItem(KEY, JSON.stringify([next, ...list.filter((v) => v !== prev)].slice(0, MAX)));
  } catch {
    // Storage full or blocked: home just loses this signal.
  }
}

/** Remember that a collection page was opened; pass null until its data has loaded. */
export function useRecordVisit(e: Entity | null): void {
  const kind = e?.kind;
  const id = e?.id;
  const title = e?.title;
  const subtitle = e?.subtitle;
  const artworkUrl = e?.artworkUrl;
  useEffect(() => {
    if (kind && id && title) recordVisit({ kind, id, title, subtitle, artworkUrl });
  }, [kind, id, title, subtitle, artworkUrl]);
}

/** Visit entry for the shared album / YT playlist page, keyed by its route. */
export function albumVisit(route: string, page: AlbumPage | undefined): Entity | null {
  if (!page) return null;
  const [, base, id] = route.split('/');
  if (!id) return null;
  const kind = base === 'ytplaylist' ? 'ytplaylist' : 'album';
  return { kind, id, title: page.title, subtitle: page.artist, artworkUrl: page.artworkUrl };
}
