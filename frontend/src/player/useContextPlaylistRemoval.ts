import type { Track } from '../api/types';
import { usePlaylist } from '../api/queries';
import { useRemoveFromPlaylist } from '../api/mutations';
import { isPassive, useDisplayContext } from './connect';
import { usePlayerStore } from './store';
import { playlistEntryFor } from './playlistEntry';

/**
 * Playing from one of your playlists: the song menu offers "Remove from This Playlist".
 * Returns that handler for the shown track, or undefined.
 */
export function useContextPlaylistRemoval(track: Track | undefined): (() => void) | undefined {
  const context = useDisplayContext();
  const playlistId = context?.route?.match(/^\/playlist\/(\d+)$/)?.[1];
  const playlist = usePlaylist(playlistId ? Number(playlistId) : undefined);
  const removeEntry = useRemoveFromPlaylist();
  // The local queue entry knows which copy of a duplicated track is playing (when queued from a row).
  const current = usePlayerStore((s) => s.current);
  const queued = !isPassive() && current?.track.id === track?.id ? current?.entryId : undefined;
  const entry = track && playlistEntryFor(playlist.data?.entries ?? [], track.id, queued);
  return entry && entry.entryId > 0 && playlistId ? () => removeEntry.mutate(Number(playlistId), entry.entryId) : undefined;
}
