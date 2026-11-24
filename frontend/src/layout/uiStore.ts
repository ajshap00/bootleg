import { create } from 'zustand';

/** Desktop right panel views. 'now' (Now Playing) is the home view; queue and lyrics take it over. */
export type RightPanelKind = 'now' | 'queue' | 'lyrics';

interface UiState {
  /** Shown view, or null when the panel is closed. */
  rightPanel: RightPanelKind | null;
  /**
   * Player bar toggle. Closed: opens on that view. Queue or lyrics again: back to Now Playing.
   * Now Playing again: closes the panel.
   */
  toggleRightPanel: (kind: RightPanelKind) => void;
  /** Show a view (no toggle). */
  openRightPanel: (kind: RightPanelKind) => void;
  closeRightPanel: () => void;
  /** A track is loaded (any viewport). Without one the desktop Now Playing panel steps aside. */
  hasTrack: boolean;
  setHasTrack: (hasTrack: boolean) => void;
  /** Mobile only: the player sets this when a track is loaded so the shell reserves mini-player space. */
  playerVisible: boolean;
  setPlayerVisible: (visible: boolean) => void;
  /** Desktop sidebar drawn icons-only (dragged below the snap width). Widths live in panelSizes.ts. */
  sidebarCollapsed: boolean;
  /** Desktop: the page would get under 800px beside the panel (panelSizes.ts). Read through panelVisible. */
  panelNoRoom: boolean;
  /** DOM node registered by <PlayerSlot/>; target for <PlayerPortal/>. */
  playerSlot: HTMLElement | null;
  setPlayerSlot: (el: HTMLElement | null) => void;
}

const PANEL_KEY = 'bootleg.rightPanel.v1';

/** The panel opens on Now Playing by default; closing (or a last view) is remembered on this device. */
function savedPanel(): RightPanelKind | null {
  try {
    const v = localStorage.getItem(PANEL_KEY);
    if (v === 'closed') return null;
    return v === 'queue' || v === 'lyrics' ? v : 'now';
  } catch {
    return 'now';
  }
}

function savePanel(kind: RightPanelKind | null): { rightPanel: RightPanelKind | null } {
  try {
    localStorage.setItem(PANEL_KEY, kind ?? 'closed');
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
  return { rightPanel: kind };
}

/**
 * Whether the right panel is drawn. Without room, or with nothing loaded, Now Playing steps aside
 * (no 320px "Nothing playing") and the saved choice is kept; queue and lyrics, opened on purpose, always show.
 */
export function panelVisible(s: Pick<UiState, 'rightPanel' | 'panelNoRoom' | 'hasTrack'>): boolean {
  return s.rightPanel !== null && !(s.rightPanel === 'now' && (s.panelNoRoom || !s.hasTrack));
}

export const useUiStore = create<UiState>((set) => ({
  rightPanel: savedPanel(),
  toggleRightPanel: (kind) =>
    set((s) => savePanel(s.rightPanel !== kind ? kind : kind === 'now' ? null : 'now')),
  openRightPanel: (kind) => set(savePanel(kind)),
  closeRightPanel: () => set(savePanel(null)),
  hasTrack: false,
  setHasTrack: (hasTrack) => set({ hasTrack }),
  playerVisible: false,
  setPlayerVisible: (playerVisible) => set({ playerVisible }),
  sidebarCollapsed: false,
  panelNoRoom: false,
  playerSlot: null,
  setPlayerSlot: (playerSlot) => set({ playerSlot }),
}));
