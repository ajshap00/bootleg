import { create } from 'zustand';

/**
 * Offline = the device has no network, or the server did not answer (PC off behind
 * Tailscale). `client.ts` reports every API answer here; the service worker marks
 * answers it served from cache with `X-Bootleg-Offline: 1`.
 */
interface ConnectivityState {
  deviceOnline: boolean;
  serverReachable: boolean;
}

export const useConnectivity = create<ConnectivityState>(() => ({
  deviceOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
  serverReachable: true,
}));

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => useConnectivity.setState({ deviceOnline: true, serverReachable: true }));
  window.addEventListener('offline', () => useConnectivity.setState({ deviceOnline: false }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !useConnectivity.getState().serverReachable) void probe();
  });
}

const PROBE_MS = 15_000;
let probeTimer: number | undefined;

/** While the server is unreachable, ask it again now and then (offline views make no requests). */
async function probe(): Promise<void> {
  if (!navigator.onLine) return;
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
    const json = res.headers.get('Content-Type')?.includes('json');
    reportServer(res.headers.get('X-Bootleg-Offline') !== '1' && (json || res.status < 502));
  } catch {
    reportServer(false);
  }
}

/** Record whether the last API request reached the server. */
export function reportServer(reachable: boolean): void {
  if (reachable) {
    window.clearInterval(probeTimer);
    probeTimer = undefined;
  } else if (probeTimer === undefined) {
    probeTimer = window.setInterval(() => void probe(), PROBE_MS);
  }
  if (useConnectivity.getState().serverReachable !== reachable) useConnectivity.setState({ serverReachable: reachable });
}

export function isOffline(): boolean {
  const s = useConnectivity.getState();
  return !s.deviceOnline || !s.serverReachable;
}

export function useIsOffline(): boolean {
  return useConnectivity((s) => !s.deviceOnline || !s.serverReachable);
}
