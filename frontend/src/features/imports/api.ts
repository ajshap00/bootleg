import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import type { Playlist, Track } from '../../api/types';
import { announce } from './jobs';
import { useImportStore } from './importStore';
import { plural } from '../album/format';

export function useCommitSpotify() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { name: string; tracks: Track[] }) => api.post<Playlist>('/api/import/spotify/commit', v),
    // Hook-level so it still completes if the user leaves the review screen mid-request.
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: qk.playlists });
      useImportStore.getState().clear();
      announce(`Created ${p.name} with ${plural(p.trackCount, 'song')}`, `/playlist/${p.id}`, 'Open');
    },
  });
}

export function useUndoSpotifyHistory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.del<{ removed: number }>('/api/import/spotify-history'),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['stats'] });
      void qc.invalidateQueries({ queryKey: ['history'] });
    },
  });
}
