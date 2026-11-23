import { create } from 'zustand';

export type RightPanelKind = 'queue' | 'lyrics';

interface UiState {
  rightPanel: RightPanelKind | null;
  /** Toggle a panel; selecting the open one closes it, another one swaps. */
  toggleRightPanel: (kind: RightPanelKind) => void;
  /** Show a panel (no toggle). */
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

export const useUiStore = create<UiState>((set) => ({
  rightPanel: null,
  toggleRightPanel: (kind) => set((s) => ({ rightPanel: s.rightPanel === kind ? null : kind })),
  openRightPanel: (kind) => set({ rightPanel: kind }),
  closeRightPanel: () => set({ rightPanel: null }),
  playerVisible: false,
  setPlayerVisible: (playerVisible) => set({ playerVisible }),
  sidebarCollapsed: false,
  playerSlot: null,
  setPlayerSlot: (playerSlot) => set({ playerSlot }),
}));
