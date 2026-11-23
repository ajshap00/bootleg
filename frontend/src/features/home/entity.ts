/** A collection the home page can show: everything except single songs. */
export type EntityKind = 'album' | 'mixtape' | 'playlist' | 'ytplaylist' | 'artist';

export interface Entity {
  kind: EntityKind;
  /** browseId, mixtape videoId, YT playlist id, or a user playlist's numeric id as a string. */
  id: string;
  title: string;
  /** Artist or author name, when known. */
  subtitle?: string | null;
  artworkUrl?: string | null;
}

const BASE: Record<EntityKind, string> = {
  album: '/album/',
  mixtape: '/mixtape/',
  playlist: '/playlist/',
  ytplaylist: '/ytplaylist/',
  artist: '/artist/',
};

/** The page the entity opens; also its identity across every signal. */
export function entityRoute(e: Pick<Entity, 'kind' | 'id'>): string {
  return BASE[e.kind] + encodeURIComponent(e.id);
}
