import { LayoutGroup, MotionConfig } from 'motion/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserRouter } from 'react-router';
import { isApiError, setUnauthorizedHandler } from './api/client';
import { AppShell } from './layout/AppShell';
import { Placeholder } from './layout/placeholders';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      retry: (count, error) => !(isApiError(error) && error.status >= 400 && error.status < 500) && count < 2,
    },
  },
});

/** Placeholder pages; each feature phase swaps its route element for the real page. */
const router = createBrowserRouter([
  { path: '/login', element: <Placeholder title="Sign in" variant="empty" icon="heart" description="Authentication arrives with the library phase." /> },
  {
    element: <AppShell />,
    children: [
      { path: '/', element: <Placeholder title="Home" variant="home" /> },
      { path: '/search', element: <Placeholder title="Search" variant="list" /> },
      { path: '/artist/:id', element: <Placeholder title="Artist" variant="detail" /> },
      { path: '/album/:id', element: <Placeholder title="Album" variant="detail" /> },
      { path: '/ytplaylist/:id', element: <Placeholder title="Playlist" variant="detail" /> },
      { path: '/playlist/:id', element: <Placeholder title="Playlist" variant="detail" /> },
      { path: '/mixtape/:videoId', element: <Placeholder title="Mixtape" variant="detail" /> },
      { path: '/library', element: <Placeholder title="Library" variant="grid" /> },
      { path: '/library/liked', element: <Placeholder title="Liked Songs" variant="list" /> },
      { path: '/library/albums', element: <Placeholder title="Albums" variant="grid" /> },
      { path: '/library/artists', element: <Placeholder title="Artists" variant="grid" /> },
      { path: '/library/history', element: <Placeholder title="Recently played" variant="list" /> },
      { path: '/stats', element: <Placeholder title="Stats" variant="empty" icon="clock" /> },
      { path: '/import', element: <Placeholder title="Import" variant="empty" icon="plus" /> },
      { path: '/settings', element: <Placeholder title="Settings" variant="empty" icon="settings" /> },
      { path: '*', element: <Placeholder title="Not found" variant="empty" icon="search" description="That page does not exist." /> },
    ],
  },
]);

setUnauthorizedHandler(() => {
  if (window.location.pathname !== '/login') void router.navigate('/login', { replace: true });
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <LayoutGroup>
          <RouterProvider router={router} />
        </LayoutGroup>
      </MotionConfig>
    </QueryClientProvider>
  );
}
