/**
 * Loaders for the secondary routes, which ship as separate chunks. App.tsx wraps them in
 * React.lazy; nav links call `preloadRoute` on hover so the chunk is ready by the click.
 */
export const routeLoaders = {
  playlist: () => import('../features/playlists/PlaylistPage'),
  mixtape: () => import('../features/mixtape'),
  unofficial: () => import('../features/unofficial'),
  liked: () => import('../features/library/LikedSongsPage'),
  saved: () => import('../features/library/SavedPages'),
  history: () => import('../features/library/HistoryPage'),
  downloads: () => import('../features/downloads/DownloadsPage'),
  stats: () => import('../features/stats'),
  import: () => import('../features/imports'),
  shares: () => import('../features/shares/SharesPage'),
  settings: () => import('../features/settings'),
  notFound: () => import('./placeholders'),
};

const BY_PATH: Record<string, () => Promise<unknown>> = {
  '/library/liked': routeLoaders.liked,
  '/library/albums': routeLoaders.saved,
  '/library/artists': routeLoaders.saved,
  '/library/history': routeLoaders.history,
  '/library/downloads': routeLoaders.downloads,
  '/stats': routeLoaders.stats,
  '/import': routeLoaders.import,
  '/shares': routeLoaders.shares,
  '/settings': routeLoaders.settings,
};

/** Start loading the chunk behind a nav path (no-op for eager routes). */
export function preloadRoute(path: string): void {
  void BY_PATH[path]?.().catch(() => undefined);
}
