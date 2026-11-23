import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router';
import { api } from '../../api/client';
import { clearPersistedQueries } from '../../api/persist';
import type { User } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import { stopConnect } from '../../player/connect';
import { useRecentSearches } from '../search/recentStore';
import { ME_KEY } from './useMe';

export interface LoginInput {
  username: string;
  password: string;
}

interface FromState {
  from?: { pathname: string; search?: string; hash?: string };
}

/** Sets ['me'] on success and returns to the page RequireAuth saved, or '/'. */
export function useLogin() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  return useMutation({
    mutationFn: (input: LoginInput) => api.post<User>('/api/auth/login', input),
    onSuccess: (user) => {
      qc.setQueryData<User | null>(ME_KEY, user);
      const from = (location.state as FromState | null)?.from;
      const target = from && from.pathname !== '/login' ? `${from.pathname}${from.search ?? ''}${from.hash ?? ''}` : '/';
      void navigate(target, { replace: true });
    },
  });
}

/** Clears every cached query (per-user data), then goes to /login. */
export function useLogout() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => api.post<{ ok: boolean }>('/api/auth/logout'),
    onSettled: () => {
      // Queue, resume position and recent searches belong to the user who is leaving.
      stopConnect(); // first: resetting the player must not publish to the leaving user's session
      usePlayerStore.getState().resetSession();
      useRecentSearches.getState().clear();
      localStorage.removeItem('bootleg-player-position');
      qc.clear();
      clearPersistedQueries();
      qc.setQueryData<User | null>(ME_KEY, null);
      void navigate('/login', { replace: true });
    },
  });
}
