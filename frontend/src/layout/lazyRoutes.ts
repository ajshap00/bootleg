/**
 * Loaders for the secondary routes, which ship as separate chunks. App.tsx wraps them in
 * React.lazy; nav links call `preloadRoute` on hover so the chunk is ready by the click.
 */

/** Modules that have finished loading, keyed by loader: a route whose chunk is in renders without suspending. */
const loaded = new Map<() => Promise<unknown>, unknown>();

function remember<M>(load: () => Promise<M>): () => Promise<M> {
  const wrapped = () =>
    load().then((m) => {
      loaded.set(wrapped, m);
      return m;
    });
  return wrapped;
}

/** The module behind `load` if it has already loaded. */
export function loadedModule<M>(load: () => Promise<M>): M | undefined {
  return loaded.get(load) as M | undefined;
}

export const routeLoaders = {
  playlist: remember(() => import('../features/playlists/PlaylistPage')),
  mixtape: remember(() => import('../features/mixtape')),
  unofficial: remember(() => import('../features/unofficial')),
  liked: remember(() => import('../features/library/LikedSongsPage')),
  saved: remember(() => import('../features/library/SavedPages')),
  history: remember(() => import('../features/library/HistoryPage')),
  downloads: remember(() => import('../features/downloads/DownloadsPage')),
  stats: remember(() => import('../features/stats')),
  import: remember(() => import('../features/imports')),
  shares: remember(() => import('../features/shares/SharesPage')),
  settings: remember(() => import('../features/settings')),
  notFound: remember(() => import('./placeholders')),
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

const BY_PREFIX: [string, () => Promise<unknown>][] = [
  ['/playlist/', routeLoaders.playlist],
  ['/mixtape/', routeLoaders.mixtape],
  ['/unofficial/', routeLoaders.unofficial],
  ['/stats/', routeLoaders.stats],
];

function loaderFor(path: string): (() => Promise<unknown>) | undefined {
  return BY_PATH[path] ?? BY_PREFIX.find(([prefix]) => path.startsWith(prefix))?.[1];
}

/** Start loading the chunk behind a nav path (no-op for eager routes). */
export function preloadRoute(path: string): Promise<unknown> {
  return loaderFor(path)?.().catch(() => undefined) ?? Promise.resolve();
}

/** Once the app is idle, load the chunks of the routes people revisit, so no tab switch waits on the network. */
export function preloadMainRoutes(): void {
  const run = () => {
    for (const load of [routeLoaders.playlist, routeLoaders.liked, routeLoaders.saved, routeLoaders.history, routeLoaders.stats, routeLoaders.settings]) {
      void load().catch(() => undefined);
    }
  };
  // Safari has no requestIdleCallback.
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 3000 });
  else setTimeout(run, 1500);
}
