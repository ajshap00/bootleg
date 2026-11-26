import { lazy, Suspense, useEffect, useState } from 'react';
import type { ComponentType } from 'react';
import { LayoutGroup, MotionConfig } from 'motion/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserRouter } from 'react-router';
import { setUnauthorizedHandler } from './api/client';
import { queryClient } from './api/queryClient';
import { prefetchTaste, useShares } from './api/queries';
import { setImportNavigator } from './features/imports/jobs';
import { useConnectivity } from './api/connectivity';
import { resetUserState } from './features/auth/resetUserState';
import { AppShell } from './layout/AppShell';
import { LoginPage, RequireAuth } from './features/auth';
import { SearchPage } from './features/search';
import { ArtistPage } from './features/artist';
import { AlbumPage, YtPlaylistPage } from './features/album';
import { HomePage, MixPage } from './features/home';
import { LibraryPage } from './features/library';
import { PlaylistPickerHost, SidebarPlaylists } from './features/playlists';
import { EditDetailsHost } from './features/tracks/EditDetailsSheet';
import { ShareHost, ShareWatcher } from './features/shares';
import { PaletteHost } from './features/palette';
import { LyricsPrefetcher } from './features/lyrics';
import { DownloadsHost } from './features/downloads';
import { loadedModule, routeLoaders } from './layout/lazyRoutes';
import { installNavTransitions } from './layout/navTransition';
import { installBackToClose } from './ui/useBackToClose';
import { Skeleton, SkeletonTrackRow } from './ui/Skeleton';

/**
 * A lazy route page that renders at once, without a Suspense fallback, when its chunk has already
 * loaded (idle preload, hover, or the cold-start preload in main.tsx).
 */
function routePage<M>(load: () => Promise<M>, pick: (m: M) => ComponentType): ComponentType {
  const Lazy = lazy(() => load().then((m) => ({ default: pick(m) })));
  return function RoutePage() {
    // Chosen once per mount: switching component type later would remount the page.
    const [Page] = useState(() => {
      const m = loadedModule(load);
      return m ? pick(m) : Lazy;
    });
    return <Page />;
  };
}

// Secondary routes load as separate chunks; home, search, album and artist stay in the main bundle.
const PlaylistPage = routePage(routeLoaders.playlist, (m) => m.PlaylistPage);
const MixtapePage = routePage(routeLoaders.mixtape, (m) => m.MixtapePage);
const UnofficialPage = routePage(routeLoaders.unofficial, (m) => m.UnofficialPage);
const LikedSongsPage = routePage(routeLoaders.liked, (m) => m.LikedSongsPage);
const SavedAlbumsPage = routePage(routeLoaders.saved, (m) => m.SavedAlbumsPage);
const SavedArtistsPage = routePage(routeLoaders.saved, (m) => m.SavedArtistsPage);
const HistoryPage = routePage(routeLoaders.history, (m) => m.HistoryPage);
const StatsPage = routePage(routeLoaders.stats, (m) => m.StatsPage);
const ArtistStatsPage = routePage(routeLoaders.stats, (m) => m.ArtistStatsPage);
const AlbumStatsPage = routePage(routeLoaders.stats, (m) => m.AlbumStatsPage);
const GenreStatsPage = routePage(routeLoaders.stats, (m) => m.GenreStatsPage);
const ImportPage = routePage(routeLoaders.import, (m) => m.ImportPage);
const SharesPage = routePage(routeLoaders.shares, (m) => m.SharesPage);
const DownloadsPage = routePage(routeLoaders.downloads, (m) => m.DownloadsPage);
const SettingsPage = routePage(routeLoaders.settings, (m) => m.SettingsPage);
const NotFound = routePage(routeLoaders.notFound, (m) => m.NotFound);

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

/** AppShell with the desktop sidebar playlists (it owns its create button) and the add-to-playlist picker host. */
function ShellWithPlaylists() {
  // Signed in from here on: load the taste profile now, so the first search ranks with it.
  useEffect(() => prefetchTaste(queryClient), []);
  const unseenShares = useShares().data?.filter((s) => !s.seen).length ?? 0;
  return (
    <>
      <AppShell sidebarPlaylists={<SidebarPlaylists />} sidebarBadges={{ '/shares': unseenShares }} />
      <ShareWatcher />
      <PlaylistPickerHost />
      <PaletteHost />
      <ShareHost />
      <EditDetailsHost />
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
      { path: '/mix/:id', element: <MixPage /> },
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

installNavTransitions(router);
// After the slide wrapper, so it runs first: overlay history entries come off before any navigation.
installBackToClose(router);

// Back online (device or server): reload whatever failed or showed cached data while offline.
useConnectivity.subscribe((s, prev) => {
  const online = s.deviceOnline && s.serverReachable;
  if (online && !(prev.deviceOnline && prev.serverReachable)) void queryClient.refetchQueries({ type: 'active' });
});

setImportNavigator((to) => void router.navigate(to));

setUnauthorizedHandler(() => {
  if (window.location.pathname === '/login') return;
  const from = router.state.location;
  // Session expired, not a sign-out: unsent plays wait for this user's next sign-in.
  resetUserState(queryClient, { keepOutbox: true });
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
