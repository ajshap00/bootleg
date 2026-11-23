import type { Track } from '../api/types';
import { usePlaylist } from '../api/queries';
import { useRemoveFromPlaylist } from '../api/mutations';
import { useDisplayContext } from './connect';

/**
 * Playing from one of your playlists: the song menu offers "Remove from This Playlist".
 * Returns that handler for the shown track, or undefined.
 */
export function useContextPlaylistRemoval(track: Track | undefined): (() => void) | undefined {
  const context = useDisplayContext();
  const playlistId = context?.route?.match(/^\/playlist\/(\d+)$/)?.[1];
  const playlist = usePlaylist(playlistId ? Number(playlistId) : undefined);
  const removeEntry = useRemoveFromPlaylist();
  const entry = track && playlist.data?.entries.find((e) => e.track.id === track.id);
  return entry && entry.entryId > 0 && playlistId ? () => removeEntry.mutate(Number(playlistId), entry.entryId) : undefined;
}
