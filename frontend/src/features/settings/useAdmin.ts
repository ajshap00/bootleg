import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { qk } from '../../api/queries';
import type { User } from '../../api/types';

export interface Health {
  ok: boolean;
  ytdlpVersion: string;
}

export interface UpdateYtdlpResult {
  ok: boolean;
  before: string;
  after: string;
  output: string;
}

export const HEALTH_KEY = ['health'] as const;
export const YTDLP_KEY = ['update-ytdlp'] as const;

export function useHealth(enabled: boolean) {
  return useQuery({
    queryKey: HEALTH_KEY,
    queryFn: () => api.get<Health>('/api/health'),
    enabled,
    staleTime: 60_000,
  });
}

export function useAddUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { username: string; password: string }) => api.post<User>('/api/admin/users', input),
    onSuccess: (user) => {
      qc.setQueryData<User[]>(qk.users, (old) => (old ? [...old, user] : [user]));
      void qc.invalidateQueries({ queryKey: qk.users });
    },
  });
}

export function useUpdateYtdlp() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: YTDLP_KEY,
    mutationFn: () => api.post<UpdateYtdlpResult>('/api/admin/update-ytdlp'),
    onSuccess: (r) => {
      qc.setQueryData<Health>(HEALTH_KEY, (old) => (old ? { ...old, ytdlpVersion: r.after } : old));
      void qc.invalidateQueries({ queryKey: HEALTH_KEY });
    },
  });
}
