import { LayoutGroup, MotionConfig } from 'motion/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserRouter } from 'react-router';
import { isApiError, setUnauthorizedHandler } from './api/client';
import { AppShell } from './layout/AppShell';
import { Placeholder } from './layout/placeholders';
import { LoginPage, ME_KEY, RequireAuth } from './features/auth';
import { SearchPage } from './features/search';
import { ArtistPage } from './features/artist';
import { AlbumPage, YtPlaylistPage } from './features/album';
import { HomePage } from './features/home';
import { HistoryPage, LibraryPage, LikedSongsPage, SavedAlbumsPage, SavedArtistsPage } from './features/library';
import { PlaylistPage, PlaylistPickerHost, SidebarPlaylists } from './features/playlists';
import { SettingsPage } from './features/settings';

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

/** AppShell with the desktop sidebar playlists (it owns its create button) and the add-to-playlist picker host. */
function ShellWithPlaylists() {
  return (
    <>
      <AppShell sidebarPlaylists={<SidebarPlaylists />} />
      <PlaylistPickerHost />
    </>
  );
}

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <ShellWithPlaylists />,
        children: [
      { path: '/', element: <HomePage /> },
      { path: '/search', element: <SearchPage /> },
      { path: '/artist/:id', element: <ArtistPage /> },
      { path: '/album/:id', element: <AlbumPage /> },
      { path: '/ytplaylist/:id', element: <YtPlaylistPage /> },
      { path: '/playlist/:id', element: <PlaylistPage /> },
      { path: '/mixtape/:videoId', element: <Placeholder title="Mixtape" variant="detail" /> },
      { path: '/library', element: <LibraryPage /> },
      { path: '/library/liked', element: <LikedSongsPage /> },
      { path: '/library/albums', element: <SavedAlbumsPage /> },
      { path: '/library/artists', element: <SavedArtistsPage /> },
      { path: '/library/history', element: <HistoryPage /> },
      { path: '/stats', element: <Placeholder title="Stats" variant="empty" icon="clock" /> },
      { path: '/import', element: <Placeholder title="Import" variant="empty" icon="plus" /> },
      { path: '/settings', element: <SettingsPage /> },
      { path: '*', element: <Placeholder title="Not found" variant="empty" icon="search" description="That page does not exist." /> },
        ],
      },
    ],
  },
]);

setUnauthorizedHandler(() => {
  if (window.location.pathname === '/login') return;
  const from = router.state.location;
  queryClient.clear();
  queryClient.setQueryData(ME_KEY, null);
  void router.navigate('/login', { replace: true, state: { from } });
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
