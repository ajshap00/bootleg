import type { QueryClient } from '@tanstack/react-query';
import { clearPersistedQueries } from '../../api/persist';
import type { User } from '../../api/types';
import { stopConnect } from '../../player/connect';
import { POSITION_KEY } from '../../player/engine';
import { clearHistoryOutbox } from '../../player/history';
import { usePlayerStore } from '../../player/store';
import { clearImportState } from '../imports/jobs';
import { useRecentSearches } from '../search/recentStore';
import { ME_KEY } from './useMe';

/**
 * Drop everything that belongs to the signed-in user: on sign-out and when the session expires.
 * Queue, saved position, unsent plays, recent searches and cached queries all go. On session expiry
 * (`keepOutbox`) unsent plays stay: each is tagged with its user and only that user's next session sends it.
 */
export function resetUserState(qc: QueryClient, { keepOutbox = false }: { keepOutbox?: boolean } = {}): void {
  stopConnect(); // first: resetting the player must not publish to the leaving user's session
  usePlayerStore.getState().resetSession();
  useRecentSearches.getState().clear();
  clearImportState();
  if (!keepOutbox) clearHistoryOutbox();
  try {
    localStorage.removeItem(POSITION_KEY);
  } catch {
    /* storage unavailable */
  }
  qc.clear();
  clearPersistedQueries();
  qc.setQueryData<User | null>(ME_KEY, null);
}
