import { lazy, Suspense } from 'react';
import type { ComponentType } from 'react';
import { LayoutGroup, MotionConfig } from 'motion/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserRouter } from 'react-router';
import { isApiError, setUnauthorizedHandler } from './api/client';
import { useConnectivity } from './api/connectivity';
import { AppShell } from './layout/AppShell';
import { LoginPage, ME_KEY, RequireAuth } from './features/auth';
import { SearchPage } from './features/search';
import { ArtistPage } from './features/artist';
import { AlbumPage, YtPlaylistPage } from './features/album';
import { HomePage } from './features/home';
import { LibraryPage } from './features/library';
import { PlaylistPickerHost, SidebarPlaylists } from './features/playlists';
import { ShareHost } from './features/shares';
import { PaletteHost } from './features/palette';
import { LyricsPrefetcher } from './features/lyrics';
import { DownloadsHost } from './features/downloads';
import { routeLoaders } from './layout/lazyRoutes';
import { Skeleton, SkeletonTrackRow } from './ui/Skeleton';

// Secondary routes load as separate chunks; home, search, album and artist stay in the main bundle.
const PlaylistPage = lazy(() => routeLoaders.playlist().then((m) => ({ default: m.PlaylistPage })));
const MixtapePage = lazy(() => routeLoaders.mixtape().then((m) => ({ default: m.MixtapePage })));
const UnofficialPage = lazy(() => routeLoaders.unofficial().then((m) => ({ default: m.UnofficialPage })));
const LikedSongsPage = lazy(() => routeLoaders.liked().then((m) => ({ default: m.LikedSongsPage })));
const SavedAlbumsPage = lazy(() => routeLoaders.saved().then((m) => ({ default: m.SavedAlbumsPage })));
const SavedArtistsPage = lazy(() => routeLoaders.saved().then((m) => ({ default: m.SavedArtistsPage })));
const HistoryPage = lazy(() => routeLoaders.history().then((m) => ({ default: m.HistoryPage })));
const StatsPage = lazy(() => routeLoaders.stats().then((m) => ({ default: m.StatsPage })));
const ArtistStatsPage = lazy(() => routeLoaders.stats().then((m) => ({ default: m.ArtistStatsPage })));
const AlbumStatsPage = lazy(() => routeLoaders.stats().then((m) => ({ default: m.AlbumStatsPage })));
const GenreStatsPage = lazy(() => routeLoaders.stats().then((m) => ({ default: m.GenreStatsPage })));
const ImportPage = lazy(() => routeLoaders.import().then((m) => ({ default: m.ImportPage })));
const SharesPage = lazy(() => routeLoaders.shares().then((m) => ({ default: m.SharesPage })));
const DownloadsPage = lazy(() => routeLoaders.downloads().then((m) => ({ default: m.DownloadsPage })));
const SettingsPage = lazy(() => routeLoaders.settings().then((m) => ({ default: m.SettingsPage })));
const NotFound = lazy(() => routeLoaders.notFound().then((m) => ({ default: m.NotFound })));

/** Shown for the moment a lazy route's chunk is loading. */
function RouteFallback() {
  return (
    <div className="px-4 pt-[calc(var(--safe-top)+20px)] pb-6 lg:px-8 lg:pt-8" aria-busy="true">
      <Skeleton className="mb-5 h-9 w-48" />
      <div className="-mx-4">
        {Array.from({ length: 8 }, (_, i) => (
          <SkeletonTrackRow key={i} />
        ))}
      </div>
    </div>
  );
}

function lazyRoute(Page: ComponentType) {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Page />
    </Suspense>
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Always reach fetch: offline, the service worker answers from downloaded data.
      networkMode: 'always',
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
      <PaletteHost />
      <ShareHost />
      <LyricsPrefetcher />
      <DownloadsHost />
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
      { path: '/playlist/:id', element: lazyRoute(PlaylistPage) },
      { path: '/mixtape/:videoId', element: lazyRoute(MixtapePage) },
      { path: '/unofficial/:id', element: lazyRoute(UnofficialPage) },
      { path: '/library', element: <LibraryPage /> },
      { path: '/library/liked', element: lazyRoute(LikedSongsPage) },
      { path: '/library/albums', element: lazyRoute(SavedAlbumsPage) },
      { path: '/library/artists', element: lazyRoute(SavedArtistsPage) },
      { path: '/library/history', element: lazyRoute(HistoryPage) },
      { path: '/library/downloads', element: lazyRoute(DownloadsPage) },
      { path: '/stats', element: lazyRoute(StatsPage) },
      { path: '/stats/artist/:key', element: lazyRoute(ArtistStatsPage) },
      { path: '/stats/album/:key', element: lazyRoute(AlbumStatsPage) },
      { path: '/stats/genre/:genre', element: lazyRoute(GenreStatsPage) },
      { path: '/import', element: lazyRoute(ImportPage) },
      { path: '/shares', element: lazyRoute(SharesPage) },
      { path: '/settings', element: lazyRoute(SettingsPage) },
      { path: '*', element: lazyRoute(NotFound) },
        ],
      },
    ],
  },
]);

// Back online (device or server): reload whatever failed or showed cached data while offline.
useConnectivity.subscribe((s, prev) => {
  const online = s.deviceOnline && s.serverReachable;
  if (online && !(prev.deviceOnline && prev.serverReachable)) void queryClient.refetchQueries({ type: 'active' });
});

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
