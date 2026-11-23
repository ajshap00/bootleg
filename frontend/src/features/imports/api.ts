import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import { useImportStore } from './importStore';
import type { Playlist, SpotifyImportPreview, Track, YoutubeImport } from '../../api/types';

export function useImportYoutube() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (url: string) => api.post<YoutubeImport>('/api/import/youtube', { url }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.playlists }),
  });
}

export function useImportSpotify() {
  return useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append('file', file);
      return api.post<SpotifyImportPreview>('/api/import/spotify', body);
    },
    // Hook-level so the result is kept even if the user left the page while matching.
    onSuccess: (preview) => useImportStore.getState().setPreview(preview),
  });
}

export function useCommitSpotify() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { name: string; tracks: Track[] }) => api.post<Playlist>('/api/import/spotify/commit', v),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.playlists }),
  });
}
