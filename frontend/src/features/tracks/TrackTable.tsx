import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import type { HTMLMotionProps } from 'motion/react';
import type { Label, Track } from '../../api/types';
import { trackDuration } from './duration';
import { PlayingIndicator } from '../../player/PlayingIndicator';
import { Artwork } from '../../ui/Artwork';
import { ContextMenuTrigger } from '../../ui/ContextMenu';
import { ExplicitBadge } from '../../ui/ExplicitBadge';
import { Icon } from '../../ui/Icons';
import { LabelChip } from '../../ui/LabelChip';
import { SyncedLyricsChip } from '../lyrics/SyncedLyricsChip';
import { Pressable } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { pageScroller } from '../../layout/pageScroll';
import { DownloadedMark } from '../downloads/DownloadedMark';
import type { TrackColumns } from './useTrackColumns';

/** Shared by the header and every row so the columns line up. */
function trackGrid({ album }: TrackColumns): string {
  return cn(
    'grid items-center gap-x-3 @min-[960px]:gap-x-4',
    'grid-cols-[2.25rem_minmax(0,1fr)_5.5rem_2.75rem]',
    // The Album column appears from a 720 px main column up; narrower lists drop it first.
    album && '@min-[720px]:grid-cols-[2.25rem_minmax(0,1.3fr)_minmax(0,1fr)_5.5rem_2.75rem]',
  );
}

const ALBUM_CELL = 'hidden min-w-0 @min-[720px]:block';

/** Row height and inner padding grow with the main column. */
const ROW_SPACING = 'min-h-[56px] py-1.5 @min-[960px]:min-h-[62px] @min-[960px]:py-2';

/** Sticky column header. Render it before (never inside) the list so virtualization is untouched. */
export function TrackTableHeader({ columns, className }: { columns: TrackColumns; className?: string }) {
  const sentinel = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  // Glass only while stuck: at rest the header sits on the page's tinted wash.
  useEffect(() => {
    const el = sentinel.current;
    const root = pageScroller();
    if (!el || !root) return;
    // Sticks under the desktop back bar on pushed pages (--page-top, set by AppShell).
    const top = parseFloat(getComputedStyle(root).getPropertyValue('--page-top')) || 0;
    const io = new IntersectionObserver(
      ([e]) => {
        const stuck = !!e && !e.isIntersecting && e.boundingClientRect.top < (e.rootBounds?.top ?? 0);
        bar.current?.toggleAttribute('data-stuck', stuck);
      },
      { root, rootMargin: `-${top}px 0px 0px 0px` },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <>
      <div ref={sentinel} aria-hidden="true" className="-mb-px h-px" />
      <div
        ref={bar}
        className={cn(
          'sticky top-[var(--page-top,0px)] z-sticky border-b border-white/10 transition-colors duration-150 data-[stuck]:glass data-[stuck]:border-[var(--glass-edge)]',
          className,
        )}
      >
        <div aria-hidden="true" className={cn(trackGrid(columns), 'h-9 pr-1 pl-3 text-caption font-semibold text-fg-3')}>
          <span className="text-center">#</span>
          <span>Title</span>
          {columns.album && <span className={ALBUM_CELL}>Album</span>}
          <span className="flex justify-end">
            <Icon name="clock" size={15} />
          </span>
          <span />
        </div>
      </div>
    </>
  );
}

/** Album name, linking to the album page when the track knows it. */
function AlbumCell({ track }: { track: Track }) {
  if (!track.album) return <span className={ALBUM_CELL} />;
  return (
    <span className={cn(ALBUM_CELL, 'relative truncate text-caption text-fg-2')}>
      {track.albumId ? (
        <Link
          to={`/album/${track.albumId}`}
          draggable={false}
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto underline-offset-2 hover:text-fg hover:underline"
        >
          {track.album}
        </Link>
      ) : (
        track.album
      )}
    </span>
  );
}

export interface TrackTableRowProps {
  track: Track;
  columns: TrackColumns;
  /** Shown in the # column; the playing indicator replaces it on the active row. */
  number: number;
  active: boolean;
  playing: boolean;
  showArtwork: boolean;
  labels: readonly Label[];
  liked: boolean;
  /** Handlers and label for the row's play button. */
  press: HTMLMotionProps<'button'>;
}

/**
 * One desktop row. The play button covers the whole row from underneath, so the album link can
 * be a real link beside it instead of nested inside a <button>.
 */
export function TrackTableRow({ track, columns, number, active, playing, showArtwork, labels, liked, press }: TrackTableRowProps) {
  return (
    <div
      className={cn(
        trackGrid(columns),
        ROW_SPACING,
        'relative rounded-sm pr-1 pl-3 transition-colors hover:bg-white/5 has-[>button:active]:bg-white/10',
      )}
    >
      <Pressable pressScale={1} {...press} className="absolute inset-0 rounded-sm" />
      <span className="pointer-events-none relative flex justify-center text-body text-fg-3">
        {active ? <PlayingIndicator playing={playing} /> : <span className="tabular">{number}</span>}
      </span>
      <span className="pointer-events-none relative flex min-w-0 items-center gap-3">
        {showArtwork && <Artwork src={track.artworkUrl} shape="sm" size={40} />}
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-body font-semibold', active ? 'text-accent' : 'text-fg')}>{track.title}</span>
          <span className="flex min-w-0 items-center gap-1.5">
            {labels.slice(0, 2).map((l) => (
              <LabelChip key={l} label={l} />
            ))}
            <DownloadedMark track={track} />
            <ExplicitBadge explicit={track.explicit} />
            <span className="truncate text-caption text-fg-2">{track.artist}</span>
          </span>
        </span>
      </span>
      {columns.album && <AlbumCell track={track} />}
      <span className="pointer-events-none relative flex items-center justify-end gap-2">
        {liked && <Icon name="heart-filled" size={12} className="shrink-0 text-accent" aria-label="Liked" />}
        <SyncedLyricsChip track={track} />
        {/* The cell stays (empty) so the grid columns line up. */}
        <span className="tabular text-caption text-fg-3">{trackDuration(track.duration)}</span>
      </span>
      <ContextMenuTrigger label={`More options for ${track.title}`} className="relative" />
    </div>
  );
}
