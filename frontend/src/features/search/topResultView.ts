import type { TopResult } from '../../api/types';
import type { RecentEntity } from './recentStore';
import { originSource } from './rank';
import type { SourceKind, TopPick } from './rank';

export interface View {
  title: string;
  subtitle: string;
  art?: string | null;
  round: boolean;
  to?: string;
  source?: SourceKind;
}

export function describe(top: TopResult): View {
  switch (top.type) {
    case 'track':
      return { title: top.track.title, subtitle: `Song · ${top.track.artist}`, art: top.track.artworkUrl, round: false };
    case 'album':
      return {
        title: top.album.title,
        subtitle: `${top.album.kind === 'playlist' ? 'Playlist' : 'Album'} · ${top.album.artist}`,
        art: top.album.artworkUrl,
        round: false,
        to: top.album.kind === 'playlist' ? `/ytplaylist/${top.album.browseId}` : `/album/${top.album.browseId}`,
      };
    case 'artist':
      return { title: top.artist.name, subtitle: `Artist${top.artist.subscribers ? ` · ${top.artist.subscribers}` : ''}`, art: top.artist.artworkUrl, round: true, to: `/artist/${top.artist.browseId}` };
    case 'playlist': {
      const sc = top.playlist.playlistId.startsWith('sc:');
      return {
        title: top.playlist.title,
        subtitle: `${sc ? 'Set' : 'Playlist'}${top.playlist.author ? ` · ${top.playlist.author}` : ''}`,
        art: top.playlist.artworkUrl,
        round: false,
        to: `/ytplaylist/${top.playlist.playlistId}`,
        source: sc ? 'soundcloud' : undefined,
      };
    }
  }
}

/** The pick as a TopResult, plus the row source for a song from the unified list. */
export function unpack(pick: TopPick): { top: TopResult; source?: SourceKind } {
  if (pick.kind === 'result') return { top: pick.top };
  return { top: { type: 'track', track: pick.hit.track }, source: originSource(pick.hit.origin) };
}

/** What a recent-search row remembers for this result: opens it, or plays it for a song. */
export function entityOf(top: TopResult): RecentEntity {
  const v = describe(top);
  return {
    title: v.title,
    subtitle: v.subtitle,
    artworkUrl: v.art,
    round: v.round,
    to: v.to,
    track: top.type === 'track' ? top.track : undefined,
  };
}
