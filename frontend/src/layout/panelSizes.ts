import { useUiStore } from './uiStore';

/**
 * Resizable desktop panels. Widths are CSS variables on <html> (--sidebar-w, --right-panel-w), set
 * directly so a drag never re-renders the app; only crossing the sidebar's collapse snap touches
 * React state (uiStore.sidebarCollapsed). Saved widths are preferences: a narrow window clamps
 * what is shown without overwriting them.
 */

export type PanelTarget = 'sidebar' | 'panel';

export const SIDEBAR = { min: 200, max: 400, initial: 248, collapsed: 72, snap: 140 } as const;
export const PANEL = { min: 280, max: 560, initial: 360 } as const;
/** Width the page content keeps at the least. */
const MAIN_MIN = 480;
const KEY = 'bootleg.panels.v1';

interface Sizes {
  sidebar: number;
  collapsed: boolean;
  panel: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function load(): Sizes {
  const fallback: Sizes = { sidebar: SIDEBAR.initial, collapsed: false, panel: PANEL.initial };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Sizes> | null;
    if (!raw) return fallback;
    return {
      sidebar: typeof raw.sidebar === 'number' ? clamp(raw.sidebar, SIDEBAR.min, SIDEBAR.max) : fallback.sidebar,
      collapsed: raw.collapsed === true,
      panel: typeof raw.panel === 'number' ? clamp(raw.panel, PANEL.min, PANEL.max) : fallback.panel,
    };
  } catch {
    return fallback;
  }
}

const sizes = load();

export function saveSizes() {
  try {
    localStorage.setItem(KEY, JSON.stringify(sizes));
  } catch {
    // Storage blocked (private mode): widths still apply for this session.
  }
}

function panelOpen() {
  return useUiStore.getState().rightPanel !== null;
}

/** Shown widths after fitting the window. The sidebar gives way before the panel. */
function shown(): { sidebar: number; panel: number } {
  const room = window.innerWidth - MAIN_MIN;
  const panel = clamp(sizes.panel, PANEL.min, Math.max(PANEL.min, Math.min(PANEL.max, room - SIDEBAR.collapsed)));
  const sidebar = sizes.collapsed
    ? SIDEBAR.collapsed
    : clamp(sizes.sidebar, SIDEBAR.min, Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, room - (panelOpen() ? panel : 0))));
  return { sidebar, panel };
}

/** Write the CSS variables (and the collapsed flag when it changes). Returns the shown widths. */
export function applySizes(): { sidebar: number; panel: number } {
  const w = shown();
  const root = document.documentElement.style;
  root.setProperty('--sidebar-w', `${w.sidebar}px`);
  root.setProperty('--right-panel-w', `${w.panel}px`);
  if (useUiStore.getState().sidebarCollapsed !== sizes.collapsed) useUiStore.setState({ sidebarCollapsed: sizes.collapsed });
  return w;
}

export function shownWidth(target: PanelTarget): number {
  return shown()[target];
}

/** Bounds for aria-valuemin / aria-valuemax. */
export function widthRange(target: PanelTarget): { min: number; max: number } {
  return target === 'sidebar' ? { min: SIDEBAR.collapsed, max: SIDEBAR.max } : { min: PANEL.min, max: PANEL.max };
}

/**
 * Set a width from a raw pointer/keyboard value. The sidebar snaps to icons-only below the snap
 * width and holds at its minimum between the snap and the minimum.
 */
export function setWidth(target: PanelTarget, raw: number): number {
  if (target === 'panel') {
    sizes.panel = clamp(raw, PANEL.min, PANEL.max);
  } else if (raw < SIDEBAR.snap) {
    sizes.collapsed = true;
  } else {
    sizes.collapsed = false;
    sizes.sidebar = clamp(raw, SIDEBAR.min, SIDEBAR.max);
  }
  return applySizes()[target];
}

/** Arrow-key step. Out of icons-only, any widening step opens the sidebar at its minimum. */
export function stepWidth(target: PanelTarget, delta: number): number {
  if (target === 'sidebar' && sizes.collapsed) {
    return delta > 0 ? setWidth('sidebar', SIDEBAR.min) : shownWidth('sidebar');
  }
  const current = shownWidth(target);
  // Stepping down from the sidebar's minimum collapses it.
  if (target === 'sidebar' && current + delta < SIDEBAR.min) return setWidth('sidebar', 0);
  return setWidth(target, current + delta);
}

export function resetWidth(target: PanelTarget): number {
  if (target === 'sidebar') {
    sizes.collapsed = false;
    sizes.sidebar = SIDEBAR.initial;
  } else {
    sizes.panel = PANEL.initial;
  }
  saveSizes();
  return applySizes()[target];
}

/** Desktop shell hook-up: refit on window resize and when the right panel opens or closes. */
export function watchSizes(): () => void {
  applySizes();
  const onResize = () => applySizes();
  window.addEventListener('resize', onResize);
  const unsub = useUiStore.subscribe((s, prev) => {
    if ((s.rightPanel === null) !== (prev.rightPanel === null)) applySizes();
  });
  return () => {
    window.removeEventListener('resize', onResize);
    unsub();
  };
}

// Before first paint: a reload shows the saved widths at once.
applySizes();
