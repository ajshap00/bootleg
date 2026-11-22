import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import type { Playlist, Share, Track } from '../../api/types';
import { toast } from '../../ui/toast';

export interface SendShareInput {
  toUserId: number;
  kind: 'track' | 'playlist';
  track?: Track;
  playlistId?: number;
  message?: string;
}

export function useSendShare() {
  return useMutation({
    mutationFn: (v: SendShareInput) => api.post<Share>('/api/shares', v),
    onError: (e) => toast(e.message || 'Could not send'),
  });
}

/** Marks shares seen: cache flips at once, server follows. Failures are silent; it retries next visit. */
export function useMarkSeen() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.post<{ ok: boolean }>(`/api/shares/${id}/seen`),
    onMutate: (id) => {
      qc.setQueryData<Share[]>(qk.shares, (old) => old?.map((s) => (s.id === id ? { ...s, seen: true } : s)));
    },
  });
}

export function useAcceptShare() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.post<Playlist>(`/api/shares/${id}/accept`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.playlists }),
    onError: (e) => toast(e.message || 'Could not add playlist'),
  });
}
