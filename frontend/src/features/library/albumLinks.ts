import type { AlbumSummary } from '../../api/types';

/** Route and shared-element id for a saved album, matching AlbumCard. */
export function albumLinks(a: AlbumSummary): { to: string; layoutId: string } {
  return a.kind === 'playlist'
    ? { to: `/ytplaylist/${a.browseId}`, layoutId: `art-ytplaylist-${a.browseId}` }
    : { to: `/album/${a.browseId}`, layoutId: `art-album-${a.browseId}` };
}

const KIND: Record<AlbumSummary['kind'], string> = {
  album: 'Album',
  single: 'Single',
  ep: 'EP',
  playlist: 'Playlist',
  mixtape: 'Mixtape',
};

export function albumSubtitle(a: AlbumSummary): string {
  return [KIND[a.kind], a.artist].filter(Boolean).join(' · ');
}
