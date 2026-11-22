export interface ShortcutItem {
  keys: string[];
  /** Alternative binding, shown after "or". */
  or?: string[];
  label: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

/** Apple platforms show ⌘ instead of Ctrl. */
export const IS_APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
export const MOD_KEY = IS_APPLE ? '⌘' : 'Ctrl';

/** Cheat-sheet data. Keep in sync with PaletteHost and player/keyboard.ts. */
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Playback',
    items: [
      { keys: ['Space'], label: 'Play / pause' },
      { keys: ['N'], or: ['Shift', '→'], label: 'Next track' },
      { keys: ['P'], or: ['Shift', '←'], label: 'Previous track' },
      { keys: ['←'], label: 'Back 5 seconds' },
      { keys: ['→'], label: 'Forward 5 seconds' },
      { keys: ['↑'], label: 'Volume up' },
      { keys: ['↓'], label: 'Volume down' },
      { keys: ['M'], label: 'Mute' },
    ],
  },
  {
    title: 'Modes and navigation',
    items: [
      { keys: ['S'], label: 'Shuffle' },
      { keys: ['R'], label: 'Repeat' },
      { keys: ['L'], label: 'Like current track' },
      { keys: [MOD_KEY, 'K'], label: 'Command palette' },
      { keys: ['/'], label: 'Search' },
      { keys: ['Q'], label: 'Toggle queue' },
      { keys: ['Shift', 'L'], label: 'Toggle lyrics' },
      { keys: ['?'], label: 'This cheat sheet' },
    ],
  },
];
