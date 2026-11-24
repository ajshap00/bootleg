import type { ReactNode, SVGProps } from 'react';

export type IconName =
  | 'play'
  | 'pause'
  | 'next'
  | 'prev'
  | 'shuffle'
  | 'repeat'
  | 'repeat-one'
  | 'heart'
  | 'heart-filled'
  | 'more'
  | 'link'
  | 'queue'
  | 'search'
  | 'home'
  | 'library'
  | 'plus'
  | 'chevron-down'
  | 'devices'
  | 'chevron-left'
  | 'close'
  | 'volume'
  | 'lyrics'
  | 'now-playing'
  | 'drag-handle'
  | 'check'
  | 'share'
  | 'settings'
  | 'clock'
  | 'edit'
  | 'image'
  | 'artist'
  | 'disc'
  | 'alert'
  | 'download'
  | 'downloaded'
  | 'offline'
  | 'sort'
  | 'grid'
  | 'list'
  | 'arrow-up'
  | 'arrow-down'
  | 'ytmusic'
  | 'soundcloud'
  | 'youtube';

const bar = 'M17 5.5h1.8a.7.7 0 0 1 .7.7v11.6a.7.7 0 0 1-.7.7H17a.7.7 0 0 1-.7-.7V6.2a.7.7 0 0 1 .7-.7Z';
const tri = 'M5 6.2v11.6a.9.9 0 0 0 1.4.75l8.3-5.8a.9.9 0 0 0 0-1.5L6.4 5.45A.9.9 0 0 0 5 6.2Z';
const heartPath =
  'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z';
const repeatPaths = (
  <>
    <path d="m17 2 4 4-4 4" />
    <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
    <path d="m7 22-4-4 4-4" />
    <path d="M21 13v1a4 4 0 0 1-4 4H3" />
  </>
);

/** Filled glyphs ignore stroke; outline glyphs use a 1.75 round stroke. */
const glyphs: Record<IconName, { filled?: boolean; node: ReactNode }> = {
  play: {
    filled: true,
    node: <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" />,
  },
  pause: {
    filled: true,
    node: (
      <path d="M7 4.5h3.2a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1Zm6.8 0H17a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-3.2a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1Z" />
    ),
  },
  next: {
    filled: true,
    node: (
      <>
        <path d={tri} />
        <path d={bar} />
      </>
    ),
  },
  prev: {
    filled: true,
    node: (
      <g transform="matrix(-1 0 0 1 24 0)">
        <path d={tri} />
        <path d={bar} />
      </g>
    ),
  },
  shuffle: {
    node: (
      <>
        <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
        <path d="m18 2 4 4-4 4" />
        <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
        <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
        <path d="m18 14 4 4-4 4" />
      </>
    ),
  },
  repeat: { node: repeatPaths },
  'repeat-one': {
    node: (
      <>
        {repeatPaths}
        <path d="M11 10h1v4" />
      </>
    ),
  },
  heart: { node: <path d={heartPath} /> },
  'heart-filled': { filled: true, node: <path d={heartPath} /> },
  link: {
    node: (
      <>
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </>
    ),
  },
  more: {
    filled: true,
    node: (
      <>
        <circle cx="5.5" cy="12" r="1.7" />
        <circle cx="12" cy="12" r="1.7" />
        <circle cx="18.5" cy="12" r="1.7" />
      </>
    ),
  },
  queue: {
    node: (
      <>
        <path d="M3 6h13" />
        <path d="M3 12h13" />
        <path d="M3 18h7" />
        <path d="m16 14 5 3-5 3Z" />
      </>
    ),
  },
  search: {
    node: (
      <>
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.6-3.6" />
      </>
    ),
  },
  home: {
    node: (
      <>
        <path d="M3 11.5 12 4l9 7.5" />
        <path d="M5.5 10v9.5a.5.5 0 0 0 .5.5h4v-5.5h4V20h4a.5.5 0 0 0 .5-.5V10" />
      </>
    ),
  },
  library: {
    node: (
      <>
        <path d="M4 4v16" />
        <path d="M8.5 7v13" />
        <path d="m13 6.5 3.6 13.5" />
        <path d="M20 4.5v15.5" />
      </>
    ),
  },
  plus: { node: <path d="M12 5v14M5 12h14" /> },
  'chevron-down': { node: <path d="m6 9 6 6 6-6" /> },
  'chevron-left': { node: <path d="m15 18-6-6 6-6" /> },
  close: { node: <path d="M18 6 6 18M6 6l12 12" /> },
  devices: {
    node: (
      <>
        <rect x="2.5" y="4" width="13" height="10" rx="1.5" />
        <path d="M5.5 18h7" />
        <rect x="15.5" y="9" width="6" height="11" rx="1.5" />
        <path d="M18.5 17.5h0.01" />
      </>
    ),
  },
  volume: {
    node: (
      <>
        <path d="M11 5 6 9H2v6h4l5 4V5Z" />
        <path d="M15.5 8.5a5 5 0 0 1 0 7" />
        <path d="M19 5.5a10 10 0 0 1 0 13" />
      </>
    ),
  },
  lyrics: {
    node: (
      <>
        <path d="M5 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9.5L5 20v-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z" />
        <path d="M8 8.5h8" />
        <path d="M8 12h5" />
      </>
    ),
  },
  'now-playing': {
    node: (
      <>
        <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
        <path d="M10 9.2v5.6l4.6-2.8L10 9.2Z" />
      </>
    ),
  },
  sort: { node: <path d="M4 7h16M4 12h11M4 17h6" /> },
  grid: {
    node: (
      <>
        <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
        <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
        <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
        <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
      </>
    ),
  },
  list: { node: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" /> },
  'arrow-up': { node: <path d="M12 19V5m-6 6 6-6 6 6" /> },
  'arrow-down': { node: <path d="M12 5v14m6-6-6 6-6-6" /> },
  'drag-handle': { node: <path d="M5 9h14M5 15h14" /> },
  check: { node: <path d="m5 12.5 4.5 4.5L19 7.5" /> },
  download: { node: <path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19.5h14" /> },
  downloaded: {
    filled: true,
    node: (
      <path d="M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19Zm0 4.75a.9.9 0 0 1 .9.9v6.03l2.21-2.2a.9.9 0 1 1 1.27 1.27l-3.74 3.74a.9.9 0 0 1-1.28 0l-3.74-3.74a.9.9 0 1 1 1.28-1.27l2.2 2.2V8.15a.9.9 0 0 1 .9-.9Z" />
    ),
  },
  offline: {
    node: (
      <>
        <path d="M2 8.8a15 15 0 0 1 4.2-2.6M10 5.1A15 15 0 0 1 22 8.8M5 12.4a10 10 0 0 1 3.6-2.2M15.2 10.3A10 10 0 0 1 19 12.4M8.5 16a5 5 0 0 1 7 0" />
        <path d="M12 19.5v.01M3 3l18 18" />
      </>
    ),
  },
  share: {
    node: (
      <>
        <path d="M12 3v12" />
        <path d="m7.5 7.5L12 3l4.5 4.5" />
        <path d="M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7" />
      </>
    ),
  },
  settings: {
    node: (
      <>
        <path d="M4 7h9" />
        <path d="M17 7h3" />
        <circle cx="15" cy="7" r="2" />
        <path d="M4 17h3" />
        <path d="M11 17h9" />
        <circle cx="9" cy="17" r="2" />
      </>
    ),
  },
  artist: {
    node: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
      </>
    ),
  },
  disc: {
    node: (
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="2.5" />
      </>
    ),
  },
  alert: {
    node: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7.5v5.5M12 16.5v.01" />
      </>
    ),
  },
  clock: {
    node: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </>
    ),
  },
  edit: {
    node: <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" />,
  },
  image: {
    node: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="2.5" />
        <circle cx="9" cy="9.5" r="1.75" />
        <path d="m3.5 18 5.5-5.5 4 4 2.5-2.5 5 5" />
      </>
    ),
  },
  // Source marks (monochrome): disc with a ring and play, cloud with bars, rounded play tile.
  ytmusic: {
    filled: true,
    node: (
      <path
        fillRule="evenodd"
        d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 3.8a6.2 6.2 0 1 1 0 12.4 6.2 6.2 0 0 1 0-12.4Zm0 1.4a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 0 0 0-9.6Zm-1.6 2.3v5l4.2-2.5-4.2-2.5Z"
      />
    ),
  },
  soundcloud: {
    filled: true,
    node: (
      <path d="M10.2 8.6a5.4 5.4 0 0 1 8.1 3.3 2.9 2.9 0 0 1 .8 5.7H10.2V8.6ZM7.4 10.2h1.3v7.4H7.4v-7.4Zm-2.6 1.6h1.3v5.8H4.8v-5.8Zm-2.6 1.8h1.3v4H2.2v-4Z" />
    ),
  },
  youtube: {
    filled: true,
    node: (
      <path
        fillRule="evenodd"
        d="M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4a2.5 2.5 0 0 0-1.8 1.8C2 8.8 2 12 2 12s0 3.2.4 4.8a2.5 2.5 0 0 0 1.8 1.8c1.6.4 7.8.4 7.8.4s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8c.4-1.6.4-4.8.4-4.8s0-3.2-.4-4.8ZM10 15V9l5.2 3-5.2 3Z"
      />
    ),
  },
};

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number;
}

/** Inline SVG icon. Inherits color from `currentColor`. */
export function Icon({ name, size = 24, ...rest }: IconProps) {
  const glyph = glyphs[name];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={glyph.filled ? 'currentColor' : 'none'}
      stroke={glyph.filled ? 'none' : 'currentColor'}
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {glyph.node}
    </svg>
  );
}
