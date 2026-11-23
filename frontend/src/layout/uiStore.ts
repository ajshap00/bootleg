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
  /** Mobile only: the player sets this when a track is loaded so the shell reserves mini-player space. */
  playerVisible: boolean;
  setPlayerVisible: (visible: boolean) => void;
  /** Desktop sidebar drawn icons-only (dragged below the snap width). Widths live in panelSizes.ts. */
  sidebarCollapsed: boolean;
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

export const useUiStore = create<UiState>((set) => ({
  rightPanel: savedPanel(),
  toggleRightPanel: (kind) =>
    set((s) => savePanel(s.rightPanel !== kind ? kind : kind === 'now' ? null : 'now')),
  openRightPanel: (kind) => set(savePanel(kind)),
  closeRightPanel: () => set(savePanel(null)),
  playerVisible: false,
  setPlayerVisible: (playerVisible) => set({ playerVisible }),
  sidebarCollapsed: false,
  playerSlot: null,
  setPlayerSlot: (playerSlot) => set({ playerSlot }),
}));
