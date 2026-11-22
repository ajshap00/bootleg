import { useQuery } from '@tanstack/react-query';
import { api, isApiError } from '../../api/client';
import type { User } from '../../api/types';

export const ME_KEY = ['me'] as const;

/** Resolves to the signed-in user, or null on 401 (client.ts exempts /api/auth/me from the global redirect). */
export async function fetchMe(): Promise<User | null> {
  try {
    return await api.get<User>('/api/auth/me');
  } catch (e) {
    if (isApiError(e) && e.status === 401) return null;
    throw e;
  }
}

export function useMe(options?: { refetchOnMount?: 'always' }) {
  return useQuery({ queryKey: ME_KEY, queryFn: fetchMe, staleTime: 5 * 60_000, ...options });
}
