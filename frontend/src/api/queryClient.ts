import { QueryClient } from '@tanstack/react-query';
import { isApiError } from './client';
import { isOffline } from './connectivity';

/** The app's one query client (main.tsx restores the saved cache into it before the first render). */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Always reach fetch: offline, the service worker answers from downloaded data.
      networkMode: 'always',
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      // Offline, a retry gets the same answer: show the offline state at once instead of skeletons.
      retry: (count, error) => !isOffline() && !(isApiError(error) && error.status >= 400 && error.status < 500) && count < 2,
    },
  },
});
