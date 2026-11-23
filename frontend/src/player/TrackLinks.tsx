import { useRef } from 'react';
import type { MouseEvent, PointerEvent, ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { Track } from '../api/types';
import { cn } from '../ui/cn';
import { useNowPlayingUi } from './nowPlayingStore';
import { usePlayerStore } from './store';
import { artistRoute, resolveArtistRoute, titleRoute } from './trackLinks';

/** Pointer travel (px) past which a press counts as a drag, not a tap. */
const TAP_SLOP = 8;

/** Hover underline only where hover exists (Tailwind v4 gates `hover:` on `(hover: hover)`). */
const LINK = 'hover:underline underline-offset-2 active:opacity-60';

interface LinkProps {
  className?: string;
  /** Close the Now Playing overlay before navigating (links inside it). */
  closeOverlay?: boolean;
}

/**
 * Click handling shared by every player link: drops clicks that ended a drag
 * (the Now Playing sheet moves under the finger), stops the click reaching a
 * parent that opens Now Playing, and closes the overlay when asked.
 */
function useTapHandlers(closeOverlay: boolean | undefined) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onPointerDown: (e: PointerEvent) => {
      start.current = { x: e.clientX, y: e.clientY };
    },
    /** Returns false when the click must be ignored. */
    accept: (e: MouseEvent) => {
      e.stopPropagation();
      const s = start.current;
      start.current = null;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > TAP_SLOP) {
        e.preventDefault();
        return false;
      }
      if (closeOverlay) useNowPlayingUi.getState().setOpen(false);
      return true;
    },
  };
}

function RouteLink({ to, label, className, closeOverlay, children }: LinkProps & { to: string; label: string; children: ReactNode }) {
  const tap = useTapHandlers(closeOverlay);
  return (
    <Link
      to={to}
      aria-label={label}
      draggable={false}
      onPointerDown={tap.onPointerDown}
      onClick={tap.accept}
      className={cn('inline-block max-w-full truncate align-top', LINK, className)}
    >
      {children}
    </Link>
  );
}

/** Track title: links to the mixtape, album or source context; plain text when there is none. */
export function TrackTitleLink({ track, className, closeOverlay }: LinkProps & { track: Track }) {
  const context = usePlayerStore((s) => s.context);
  const to = titleRoute(track, context);
  if (!to) return <span className={cn('block max-w-full truncate', className)}>{track.title}</span>;
  const where = to.startsWith('/album/')
    ? `album ${track.album ?? track.title}`
    : to.startsWith('/mixtape/')
      ? `mixtape${context?.kind === 'mixtape' ? ` ${context.label}` : ''}`
      : (context?.label ?? track.title);
  return (
    <RouteLink to={to} label={`Go to ${where}`} className={className} closeOverlay={closeOverlay}>
      {track.title}
    </RouteLink>
  );
}

/** Artist name: links to the artist page, or resolves one via search on tap for plain uploads. */
export function TrackArtistLink({ track, className, closeOverlay }: LinkProps & { track: Track }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const tap = useTapHandlers(closeOverlay);
  const to = artistRoute(track);
  const label = `Go to artist ${track.artist}`;
  if (to) {
    return (
      <RouteLink to={to} label={label} className={className} closeOverlay={closeOverlay}>
        {track.artist}
      </RouteLink>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      onPointerDown={tap.onPointerDown}
      onClick={(e) => {
        if (!tap.accept(e)) return;
        void resolveArtistRoute(client, track.artist).then((route) => navigate(route));
      }}
      className={cn('inline-block max-w-full truncate text-left align-top', LINK, className)}
    >
      {track.artist}
    </button>
  );
}

/** "Playing from" label: links to the context route when there is one. */
export function ContextLink({ className, closeOverlay, fallback }: LinkProps & { fallback: string }) {
  const context = usePlayerStore((s) => s.context);
  const label = context?.label ?? fallback;
  if (!context?.route) return <span className={cn('inline-block max-w-full truncate align-top', className)}>{label}</span>;
  return (
    <RouteLink to={context.route} label={`Go to ${label}`} className={className} closeOverlay={closeOverlay}>
      {label}
    </RouteLink>
  );
}
