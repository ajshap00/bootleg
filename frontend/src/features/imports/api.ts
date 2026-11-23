import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import { useImportStore } from './importStore';
import type { Playlist, SpotifyHistoryImport, SpotifyImportPreview, Track, YoutubeImport } from '../../api/types';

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

/** POST multipart `files` with XHR, since fetch reports no upload progress. */
function uploadHistory(files: File[], onProgress: (fraction: number) => void): Promise<SpotifyHistoryImport> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const body = new FormData();
    for (const f of files) body.append('files', f);
    xhr.open('POST', '/api/import/spotify-history');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as SpotifyHistoryImport);
      const d = (data ?? {}) as { message?: unknown; detail?: unknown };
      const msg = typeof d.message === 'string' ? d.message : typeof d.detail === 'string' ? d.detail : `Upload failed (${xhr.status})`;
      reject(new Error(msg));
    };
    xhr.onerror = () => reject(new Error("Couldn't reach the server. Check your connection and try again."));
    xhr.send(body);
  });
}

function invalidateListening(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: ['stats'] });
  void qc.invalidateQueries({ queryKey: ['history'] });
}

export function useImportSpotifyHistory(onProgress: (fraction: number) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (files: File[]) => uploadHistory(files, onProgress),
    onSuccess: () => invalidateListening(qc),
  });
}

export function useUndoSpotifyHistory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.del<{ removed: number }>('/api/import/spotify-history'),
    onSuccess: () => invalidateListening(qc),
  });
}
