import { useUiStore } from './uiStore';

/**
 * Resizable desktop panels. Widths are CSS variables on <html> (--sidebar-w, --right-panel-w), set
 * directly so a drag never re-renders the app; only crossing the sidebar's collapse snap touches
 * React state (uiStore.sidebarCollapsed, uiStore.panelNoRoom). Saved widths are preferences: a narrow window clamps
 * what is shown without overwriting them.
 */

export type PanelTarget = 'sidebar' | 'panel';

export const SIDEBAR = { min: 200, max: 400, initial: 248, collapsed: 72, snap: 140 } as const;
export const PANEL = { min: 280, max: 560, initial: 320 } as const;
/** Width the page content keeps at the least. */
const MAIN_MIN = 480;
/** The Now Playing panel steps aside (unrendered, preference kept) when the page would get less than this. */
const MAIN_MIN_WITH_PANEL = 800;
/** Below this window width the sidebar starts as icons only unless the user expanded it there. */
const NARROW_WINDOW = 1400;
const KEY = 'bootleg.panels.v1';

interface Sizes {
  sidebar: number;
  /** Icons-only preference for wide windows. */
  collapsed: boolean;
  /** The user expanded the sidebar in a narrow window (overrides the narrow-window auto-collapse). */
  expandedNarrow: boolean;
  panel: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function load(): Sizes {
  const fallback: Sizes = { sidebar: SIDEBAR.initial, collapsed: false, expandedNarrow: false, panel: PANEL.initial };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Sizes> | null;
    if (!raw) return fallback;
    return {
      sidebar: typeof raw.sidebar === 'number' ? clamp(raw.sidebar, SIDEBAR.min, SIDEBAR.max) : fallback.sidebar,
      collapsed: raw.collapsed === true,
      expandedNarrow: raw.expandedNarrow === true,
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

function narrow() {
  return window.innerWidth < NARROW_WINDOW;
}

/** Icons-only right now: the narrow-window choice below NARROW_WINDOW, the saved preference above. */
function isCollapsed() {
  return narrow() ? !sizes.expandedNarrow : sizes.collapsed;
}

/** Record a collapse choice for the current window class only, so a narrow window never overwrites the wide preference. */
function setCollapsed(collapsed: boolean) {
  if (narrow()) sizes.expandedNarrow = !collapsed;
  else sizes.collapsed = collapsed;
}

interface Shown {
  sidebar: number;
  panel: number;
  /** The open panel does not fit beside a MAIN_MIN_WITH_PANEL page and is not rendered. */
  panelHidden: boolean;
}

/**
 * Shown widths after fitting the window. The page keeps MAIN_MIN_WITH_PANEL beside the panel: the
 * panel narrows to its minimum first, then steps aside. Computed from the window, never measured,
 * so hiding the panel cannot feed back into the decision.
 */
function shown(): Shown {
  const vw = window.innerWidth;
  // Queue and lyrics never step aside (see panelVisible), so the sidebar gives way to them instead.
  const kind = useUiStore.getState().rightPanel;
  const forced = kind !== null && kind !== 'now' ? PANEL.min : 0;
  const sidebar = isCollapsed()
    ? SIDEBAR.collapsed
    : clamp(sizes.sidebar, SIDEBAR.min, Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, vw - MAIN_MIN - forced)));
  const room = vw - sidebar - MAIN_MIN_WITH_PANEL;
  const panel = clamp(sizes.panel, PANEL.min, Math.max(PANEL.min, Math.min(PANEL.max, room)));
  return { sidebar, panel, panelHidden: room < PANEL.min };
}

/** Write the CSS variables and the shell flags when they change. Returns the shown widths. */
export function applySizes(): Shown {
  const w = shown();
  const root = document.documentElement.style;
  root.setProperty('--sidebar-w', `${w.sidebar}px`);
  root.setProperty('--right-panel-w', `${w.panel}px`);
  const ui = useUiStore.getState();
  const sidebarCollapsed = isCollapsed();
  if (ui.sidebarCollapsed !== sidebarCollapsed || ui.panelNoRoom !== w.panelHidden) {
    useUiStore.setState({ sidebarCollapsed, panelNoRoom: w.panelHidden });
  }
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
    setCollapsed(true);
  } else {
    setCollapsed(false);
    sizes.sidebar = clamp(raw, SIDEBAR.min, SIDEBAR.max);
  }
  return applySizes()[target];
}

/** Arrow-key step. Out of icons-only, any widening step opens the sidebar at its minimum. */
export function stepWidth(target: PanelTarget, delta: number): number {
  if (target === 'sidebar' && isCollapsed()) {
    return delta > 0 ? setWidth('sidebar', SIDEBAR.min) : shownWidth('sidebar');
  }
  const current = shownWidth(target);
  // Stepping down from the sidebar's minimum collapses it.
  if (target === 'sidebar' && current + delta < SIDEBAR.min) return setWidth('sidebar', 0);
  return setWidth(target, current + delta);
}

export function resetWidth(target: PanelTarget): number {
  if (target === 'sidebar') {
    setCollapsed(false);
    sizes.sidebar = SIDEBAR.initial;
  } else {
    sizes.panel = PANEL.initial;
  }
  saveSizes();
  return applySizes()[target];
}

/** Sidebar header button: flip icons-only for the current window class and remember it. */
export function toggleSidebar(): void {
  setCollapsed(!isCollapsed());
  saveSizes();
  applySizes();
}

/** Desktop shell hook-up: refit on window resize and when the right panel changes view. */
export function watchSizes(): () => void {
  applySizes();
  const onResize = () => applySizes();
  window.addEventListener('resize', onResize);
  const unsub = useUiStore.subscribe((s, prev) => {
    if (s.rightPanel !== prev.rightPanel) applySizes();
  });
  return () => {
    window.removeEventListener('resize', onResize);
    unsub();
  };
}

// Before first paint: a reload shows the saved widths at once.
applySizes();
