/**
 * Bridge for the Windows desktop app (desktop/). Its tray menu evaluates
 * `window.bootlegDesktop.toggle()` etc. in this page, and polls `state()` for the tray tooltip.
 * In a normal browser nothing calls it.
 */
import { isPassive, transport, useConnect } from './connect';
import { usePlayerStore } from './store';

export interface DesktopPlayerState {
  title: string | null;
  artist: string | null;
  playing: boolean;
}

declare global {
  interface Window {
    bootlegDesktop?: {
      toggle: () => void;
      next: () => void;
      prev: () => void;
      state: () => DesktopPlayerState;
    };
  }
}

/** What the player UI shows: the remote device's track while passive, else the local one. */
function state(): DesktopPlayerState {
  if (isPassive()) {
    const remote = useConnect.getState().remote;
    return { title: remote?.track?.title ?? null, artist: remote?.track?.artist ?? null, playing: !!remote?.playing };
  }
  const s = usePlayerStore.getState();
  return { title: s.current?.track.title ?? null, artist: s.current?.track.artist ?? null, playing: s.playing };
}

export function startDesktopBridge(): void {
  window.bootlegDesktop = {
    toggle: () => transport.toggle(),
    next: () => transport.next(),
    prev: () => transport.prev(),
    state,
  };
}
