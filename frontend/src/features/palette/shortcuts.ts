export interface ShortcutGroup {
  title: string;
  items: { keys: string[]; label: string }[];
}

/** Cheat-sheet data. Keep in sync with PaletteHost and player/keyboard.ts. */
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Playback',
    items: [
      { keys: ['Space'], label: 'Play / pause' },
      { keys: ['N'], label: 'Next track' },
      { keys: ['P'], label: 'Previous track' },
      { keys: ['←'], label: 'Back 5 seconds' },
      { keys: ['→'], label: 'Forward 5 seconds' },
      { keys: ['Shift', '←'], label: 'Previous track' },
      { keys: ['Shift', '→'], label: 'Next track' },
      { keys: ['↑'], label: 'Volume up' },
      { keys: ['↓'], label: 'Volume down' },
      { keys: ['M'], label: 'Mute' },
      { keys: ['S'], label: 'Shuffle' },
      { keys: ['R'], label: 'Repeat' },
      { keys: ['L'], label: 'Like current track' },
    ],
  },
  {
    title: 'Navigate',
    items: [
      { keys: ['Ctrl', 'K'], label: 'Command palette' },
      { keys: ['/'], label: 'Search' },
      { keys: ['Q'], label: 'Toggle queue' },
      { keys: ['Shift', 'L'], label: 'Toggle lyrics' },
      { keys: ['?'], label: 'This cheat sheet' },
    ],
  },
];
