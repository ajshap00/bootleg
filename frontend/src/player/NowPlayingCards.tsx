import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Link } from 'react-router';
import { useArtistForCard, useCredits, useLyrics } from '../api/queries';
import type { Credit, LyricLine, Track } from '../api/types';
import { lyricsParams } from '../features/lyrics/params';
import { Glide } from '../features/lyrics/glide';
import { LINE_LOOK, LINE_LOOK_TRANSITION } from '../features/lyrics/LyricsView';
import type { LineState } from '../features/lyrics/LyricsView';
import { useActiveLine, useLyricsDelay } from '../features/lyrics/sync';
import { useIsReducedMotion } from '../design/motion';
import { Artwork } from '../ui/Artwork';
import { cn } from '../ui/cn';
import { Pressable } from '../ui/Pressable';
import { useNowPlayingUi } from './nowPlayingStore';

const PREVIEW_LINES = 5;
const CREDITS_PER_GROUP = 3;

export interface NowPlayingCardsProps {
  track: Track;
  /** Opens the full lyrics (the overlay's lyrics view, or the desktop panel's). */
  onOpenLyrics: () => void;
  /** Inside the full-screen overlay: links close it on the way out. */
  inOverlay?: boolean;
  className?: string;
}

/**
 * The cards under Now Playing: lyrics preview, about the artist, credits. Each hides itself when
 * it has nothing to show. The artist and credits load only once the cards come near the screen.
 */
export function NowPlayingCards({ track, onOpenLyrics, inOverlay = false, className }: NowPlayingCardsProps) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useNearScreen(ref);
  return (
    <div ref={ref} className={cn('flex min-h-px flex-col gap-3', className)}>
      <LyricsCard track={track} onOpen={onOpenLyrics} />
      <ArtistCard key={`a-${track.id}`} track={track} enabled={near} inOverlay={inOverlay} />
      <CreditsCard key={`c-${track.id}`} track={track} enabled={near} />
    </div>
  );
}

/**
 * True while `ref` is within a screen of the viewport (inside any scroller). Live rather than
 * per track, so a skip with the cards in view fetches the new artist and credits at once instead
 * of hiding the cards until the observer reports again.
 */
function useNearScreen(ref: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => setNear(entries.some((e) => e.isIntersecting)), { rootMargin: '100% 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return near;
}

function Card({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="fill-glass overflow-hidden rounded-md">
      <h3 id={id} className="px-4 pt-4 text-sub font-bold text-fg">
        {title}
      </h3>
      {children}
      {footer}
    </section>
  );
}

// ---- current line under the cover (mobile) ----

/** The song's time-synced lines once loaded for this track (never the previous song's placeholder), else null. */
export function useSyncedLines(track: Track): LyricLine[] | null {
  const params = lyricsParams(track);
  const q = useLyrics(params);
  if (!params || !q.data || q.isPlaceholderData) return null;
  const { synced } = q.data;
  return synced && synced.some((l) => /[\p{L}\p{N}]/u.test(l.text)) ? synced : null;
}

/**
 * The line being sung, as bare text under the cover: the Lyrics card's line looks and slide-up,
 * one line at a time, no card. The window follows that line's height (one or two lines).
 */
export function LyricLineCard({ trackKey, lines, onOpen }: { trackKey: string; lines: LyricLine[]; onOpen: () => void }) {
  return (
    <Pressable pressScale={0.98} onClick={onOpen} aria-label="Show lyrics" className="block w-full text-left">
      <SyncedPreview trackKey={trackKey} lines={lines} single />
    </Pressable>
  );
}

// ---- lyrics preview ----

function LyricsCard({ track, onOpen }: { track: Track; onOpen: () => void }) {
  const params = lyricsParams(track);
  const q = useLyrics(params);
  if (!params || !q.data) return null;
  const { synced, plain } = q.data;
  let body: ReactNode;
  // Placeholder data is the previous song's lyrics: never preview those under this song. While the
  // new ones load the card keeps its size, so a skip does not reflow the cards below.
  if (q.isPlaceholderData) body = <span className="block" style={{ height: WINDOW_PX }} />;
  else if (synced && synced.length > 0) body = <SyncedPreview key={params.videoId} trackKey={params.videoId} lines={synced} />;
  else if (plain?.trim()) body = <PlainPreview text={plain} />;
  else return null;
  return (
    <Card title="Lyrics">
      <Pressable
        pressScale={0.98}
        onClick={onOpen}
        className="block w-full px-4 pt-2 pb-4 text-left"
      >
        {body}
        <span className="mt-3 block text-caption font-semibold text-fg-2">Show lyrics</span>
      </Pressable>
    </Card>
  );
}

/** The preview window: PREVIEW_LINES lines of text-sub (22px line height). Rows are whole lines, so it always clips between lines. */
const WINDOW_PX = PREVIEW_LINES * 22;

/**
 * The line being sung and the next few, following playback (same timing and line looks as the
 * full view). Every line is laid out once in a clipped window; a line change glides the list up by
 * transform on the compositor (see Glide), keeping its speed when lines change quickly, instead of
 * re-rendering a new set of lines. Rows re-render only when their own look flips.
 */
function SyncedPreview({ trackKey, lines, single = false }: { trackKey: string; lines: LyricLine[]; single?: boolean }) {
  const [delay] = useLyricsDelay(trackKey);
  const active = useActiveLine(lines, delay);
  const reduce = useIsReducedMotion();
  // Blank and "♪" (instrumental) lines are skipped.
  const rows = useMemo(
    () => lines.flatMap((l, i) => (/[\p{L}\p{N}]/u.test(l.text) ? [{ i, text: l.text.trim() }] : [])),
    [lines],
  );
  // The top row: the line being sung, else the next one to come (before the first line, the top).
  const found = rows.findIndex((r) => r.i >= active);
  const top = found < 0 ? Math.max(0, rows.length - 1) : found;
  const list = useRef<HTMLSpanElement>(null);
  const glide = useRef<Glide | null>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    const el = list.current;
    const row = el?.children[top];
    if (!el || !(row instanceof HTMLElement)) return;
    glide.current ??= new Glide(el);
    // The first placement (mount, new rows) lands without motion; line changes glide.
    glide.current.to(-row.offsetTop, { instant: reduce || !placed.current });
    placed.current = true;
  }, [top, rows, reduce]);
  useLayoutEffect(() => () => glide.current?.stop(), []);
  return (
    // Under the cover: a fixed two-line window (a wrapped line fits) showing only the top row, so
    // nothing around it relayouts on a line change; only the list's transform and row opacity move.
    <span className="block overflow-hidden" style={{ height: single ? 44 : WINDOW_PX }} aria-hidden="true">
      <span ref={list} className="relative block">
        {rows.map(({ i, text }, k) => (
          <PreviewRow
            key={i}
            text={text}
            single={single}
            hidden={single && k !== top}
            state={i === active ? 'active' : i < active ? 'past' : 'future'}
          />
        ))}
      </span>
    </span>
  );
}

const PreviewRow = memo(function PreviewRow({
  text,
  single,
  hidden,
  state,
}: {
  text: string;
  single: boolean;
  hidden: boolean;
  state: LineState;
}) {
  return (
    <span
      style={hidden ? { opacity: 0 } : undefined}
      className={cn(
        'block origin-left line-clamp-2 text-sub motion-reduce:transition-none',
        LINE_LOOK_TRANSITION,
        // Under the cover it sits below the title in weight, like a caption.
        single ? 'font-semibold text-fg/80' : 'font-bold text-fg',
        LINE_LOOK[state],
      )}
    >
      {text}
    </span>
  );
});

function PlainPreview({ text }: { text: string }) {
  const shown = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\[.*\]$/.test(l)) // "[Chorus]" section tags
    .slice(0, PREVIEW_LINES);
  return (
    <span className="block">
      {shown.map((l, i) => (
        <span key={i} className="block line-clamp-2 text-sub font-bold text-fg">
          {l}
        </span>
      ))}
    </span>
  );
}

// ---- about the artist ----

function ArtistCard({ track, enabled, inOverlay }: { track: Track; enabled: boolean; inOverlay: boolean }) {
  const q = useArtistForCard(track.artistId, enabled);
  const [expanded, setExpanded] = useState(false);
  const artist = q.data;
  if (!track.artistId || !artist) return null;
  const photo = artist.headerUrl ?? artist.artworkUrl;
  const bio = artist.description?.trim();
  const to = `/artist/${track.artistId}`;
  const close = () => {
    if (inOverlay) useNowPlayingUi.getState().setOpen(false);
  };
  return (
    <Card title="About the artist">
      <div className="px-4 pt-3 pb-4">
        <Link
          to={to}
          onClick={close}
          aria-label={`Go to artist ${artist.name}`}
          draggable={false}
          className="group block"
        >
          {photo && <Artwork src={photo} shape="sm" aspect={16 / 9} className="w-full" />}
          <span className={cn('block truncate text-heading font-bold text-fg group-hover:underline', photo && 'mt-3')}>
            {artist.name}
          </span>
          {artist.subscribers && <span className="block text-caption text-fg-2">{artist.subscribers} subscribers</span>}
        </Link>
        {bio && (
          <>
            <p className={cn('mt-2 whitespace-pre-line text-body text-fg-2', !expanded && 'line-clamp-4')}>{bio}</p>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="-ml-1 mt-1 min-h-11 rounded-full px-1 text-caption font-semibold text-fg hover:underline"
            >
              {expanded ? 'Less' : 'More'}
            </button>
          </>
        )}
      </div>
    </Card>
  );
}

// ---- credits ----

function CreditsCard({ track, enabled }: { track: Track; enabled: boolean }) {
  const q = useCredits(track, enabled);
  const [all, setAll] = useState(false);
  const c = q.data;
  if (!c) return null;
  const groups: [string, Credit[]][] = (
    [
      ['Performers', c.performers],
      ['Writers', c.writers],
      ['Producers', c.producers],
    ] as [string, Credit[]][]
  ).filter(([, people]) => people.length > 0);
  if (groups.length === 0) return null;
  const more = groups.some(([, people]) => people.length > CREDITS_PER_GROUP);
  return (
    <Card
      title="Credits"
      footer={
        <div className="flex items-center justify-between gap-2 px-4 pb-2">
          <p className="text-caption text-fg-3">Credits from Genius</p>
          {more && (
            <button
              type="button"
              onClick={() => setAll((v) => !v)}
              aria-expanded={all}
              className="min-h-11 rounded-full px-1 text-caption font-semibold text-fg hover:underline"
            >
              {all ? 'Show less' : 'Show all'}
            </button>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-3 px-4 pt-3 pb-2">
        {groups.map(([label, people]) => (
          <div key={label}>
            <h4 className="text-micro font-semibold tracking-wide text-fg-2 uppercase">{label}</h4>
            <ul className="mt-1">
              {(all ? people : people.slice(0, CREDITS_PER_GROUP)).map((p) => (
                <li key={p.name} className="py-1">
                  <span className="block truncate text-body font-semibold text-fg">{p.name}</span>
                  {label === 'Performers' && (
                    <span className="block truncate text-caption text-fg-2">{p.roles.join(', ')}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}
