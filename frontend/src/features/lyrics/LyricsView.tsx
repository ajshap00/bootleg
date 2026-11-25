import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { LyricLine } from '../../api/types';
import { useLyrics } from '../../api/queries';
import { fadeFast, springs, useIsReducedMotion } from '../../design/motion';
import { usePlayerStore } from '../../player/store';
import { isPassive, transport, useConnect, useDisplayTrack } from '../../player/connect';
import { cn } from '../../ui/cn';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { Glide } from './glide';
import { lyricsParams } from './params';
import { currentLatency, currentLyricTime, useActiveLine, useLyricsDelay } from './sync';
import { activeIndex, formatDelay, seekPositionFor, stepDelay } from './timing';

const RESUME_MS = 4000;
/** A tap, not a scroll: the pointer moved less than this many px and lifted within TAP_MS. */
const TAP_SLOP_PX = 10;
const TAP_MS = 500;

export interface LyricsViewProps {
  /** Smaller type for the desktop side panel. */
  compact?: boolean;
  className?: string;
}

export function LyricsView({ compact = false, className }: LyricsViewProps) {
  const track = useDisplayTrack();
  const params = lyricsParams(track);
  const q = useLyrics(params);
  // A resolve-on-play track has no lookup until its match lands: skeleton while it loads, a note
  // otherwise (restored but not played yet, or a resolve that failed).
  const waiting = usePlayerStore((s) => !params && s.status !== 'loading' && s.status !== 'buffering');

  const stale = q.isPlaceholderData;
  if (!track) return <EmptyState icon="lyrics" title="No lyrics yet" description="Lyrics appear while a track plays." />;
  if (waiting) return <EmptyState icon="lyrics" title="No lyrics yet" description="Lyrics appear once this song starts playing." className={className} />;
  if (q.isPending || stale) return <LyricsSkeleton compact={compact} className={className} />;
  if (q.isError) return <ErrorState title="Couldn't load lyrics" error={q.error} onRetry={() => void q.refetch()} downloadsLink={false} />;
  const data = q.data;
  if (data?.synced && data.synced.length > 0) {
    return (
      <SyncedLyrics
        key={params?.videoId}
        trackKey={params?.videoId ?? ''}
        lines={data.synced}
        compact={compact}
        className={className}
        source={data.source}
      />
    );
  }
  if (data?.plain?.trim()) {
    return (
      <div className={cn('h-full overflow-y-auto px-6 py-6', className)}>
        <p className={cn('whitespace-pre-wrap font-semibold text-fg', compact ? 'text-sub' : 'text-heading')}>
          {data.plain.trim()}
        </p>
        <SourceCredit source={data.source} synced={false} />
      </div>
    );
  }
  return (
    <EmptyState
      icon="lyrics"
      title="No lyrics found"
      description={`We couldn't find lyrics for ${track.title}.`}
      className={className}
    />
  );
}

const SOURCE_NAMES: Record<string, string> = {
  lrclib: 'LRCLIB',
  ytmusic: 'YouTube Music',
  genius: 'Genius',
  azlyrics: 'AZLyrics',
  musixmatch: 'Musixmatch',
  applemusic: 'Apple Music',
  netease: 'NetEase',
  megalobiz: 'Megalobiz',
  lrcmux: 'Lrcmux',
};

function SourceCredit({ source, synced }: { source: string; synced: boolean }) {
  return (
    <p className="py-6 text-caption text-fg-3">
      {`Lyrics from ${SOURCE_NAMES[source] ?? source}${synced ? ' · synced' : ''}`}
    </p>
  );
}

function LyricsSkeleton({ compact, className }: { compact: boolean; className?: string }) {
  const widths = ['72%', '90%', '58%', '84%', '66%', '92%', '50%', '78%'];
  return (
    <div className={cn('flex h-full flex-col gap-6 overflow-hidden px-6 py-8', className)} aria-busy="true" aria-label="Loading lyrics">
      {widths.map((w, i) => (
        <Skeleton key={i} className={compact ? 'h-5' : 'h-7'} style={{ width: w }} />
      ))}
    </div>
  );
}

export type LineState = 'past' | 'active' | 'future';

/**
 * Line looks as plain CSS transitions on opacity and transform. They start from the same style
 * change that flips `aria-current` and the browser can run them off the main thread; the motion
 * version scaled every changed line from JS, one main-thread frame at a time.
 * Reduced motion drops the scale. Rows fade with LINE_LOOK_TRANSITION, timed to the glide.
 */
export const LINE_LOOK: Record<LineState, string> = {
  past: 'opacity-28 motion-safe:[transform:scale(0.92)]',
  active: 'opacity-100',
  future: 'opacity-50 motion-safe:[transform:scale(0.92)]',
};

/**
 * Line look change: as long as the line-to-line glide (about 450 ms), so a line lights up as it
 * arrives instead of flashing ahead of the slide. A literal class, so Tailwind sees it.
 */
export const LINE_LOOK_TRANSITION = 'transition-[opacity,transform] duration-450 ease-[var(--ease-out)]';

/** Re-renders only when its own state flips, so a line change touches two rows. */
const LyricLineRow = memo(function LyricLineRow({
  index,
  t,
  text,
  state,
  sizes,
  register,
  onSeek,
}: {
  index: number;
  t: number;
  text: string;
  state: LineState;
  sizes: string;
  register: (i: number, el: HTMLButtonElement | null) => void;
  onSeek: (t: number) => void;
}) {
  // Seek on pointerup instead of click: iOS Safari drops the click when the line moves under the
  // finger (scale animation, auto-scroll). Keyboard activation still arrives as a click (detail 0).
  const down = useRef<{ x: number; y: number; at: number; id: number } | null>(null);
  return (
    <div role="listitem">
      <Pressable
        ref={(el: HTMLButtonElement | null) => register(index, el)}
        pressScale={0.98}
        aria-current={state === 'active' ? 'true' : undefined}
        onPointerDown={(e) => {
          if (e.button === 0) down.current = { x: e.clientX, y: e.clientY, at: performance.now(), id: e.pointerId };
        }}
        onPointerUp={(e) => {
          const d = down.current;
          down.current = null;
          if (!d || d.id !== e.pointerId) return;
          const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y);
          if (moved < TAP_SLOP_PX && performance.now() - d.at < TAP_MS) onSeek(t);
        }}
        onPointerCancel={() => {
          down.current = null;
        }}
        onClick={(e) => {
          if (e.detail === 0) onSeek(t);
        }}
        className={cn('block min-h-11 w-full cursor-pointer py-2 text-left font-bold text-fg', sizes)}
      >
        <span
          className={cn(
            'block origin-left text-balance',
            LINE_LOOK_TRANSITION,
            LINE_LOOK[state],
          )}
        >
          {text.trim() ? text : '♪'}
        </span>
      </Pressable>
    </div>
  );
});

function SyncedLyrics({
  trackKey,
  lines,
  compact,
  className,
  source,
}: {
  trackKey: string;
  lines: LyricLine[];
  compact: boolean;
  className?: string;
  source: string;
}) {
  const reduce = useIsReducedMotion();
  const [delay, setDelay] = useLyricsDelay(trackKey);
  // Effects and handlers read the nudge through a ref, so a step does not rebuild every row's onSeek.
  const delayRef = useRef(delay);
  useLayoutEffect(() => {
    delayRef.current = delay;
  }, [delay]);
  const active = useActiveLine(lines, delay);
  const scroller = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const content = useRef<HTMLDivElement>(null);
  const glideRef = useRef<Glide | null>(null);
  const resumeTimer = useRef<number>(0);
  const followingRef = useRef(true);
  const [following, setFollowingState] = useState(true);
  const [pad, setPad] = useState(200);

  const setFollowing = useCallback((v: boolean) => {
    followingRef.current = v;
    setFollowingState(v);
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setPad(Math.round(el.clientHeight * 0.42));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const glide = useCallback(() => {
    if (!glideRef.current && content.current) glideRef.current = new Glide(content.current);
    return glideRef.current;
  }, []);

  /**
   * Follows a line without animating scrollTop from JS (a main-thread write every frame, which iOS
   * draws late and which fights its own scrolling). The scroller jumps to the target at once and
   * the list is shifted back by the same distance with a transform, which then glides to zero on
   * the compositor. Visually the list moves from where it was; a retarget mid-glide keeps its speed.
   */
  const scrollToActive = useCallback(
    (index: number, instant: boolean) => {
      const el = scroller.current;
      const line = lineRefs.current[Math.max(0, index)];
      const g = glide();
      if (!el || !line || !g) return;
      const target = Math.max(0, line.offsetTop - el.clientHeight / 2 + line.offsetHeight / 2);
      const shown = el.scrollTop - g.sample().y; // where the list appears right now
      el.scrollTop = target;
      // Read back: near the ends the scroller clamps the target.
      if (instant || reduce) g.to(0, { instant: true });
      else g.to(0, { from: el.scrollTop - shown });
    },
    [reduce, glide],
  );

  /** A finger or wheel takes over: drop the glide and fold what was left of it into scrollTop, so nothing jumps. */
  const releaseGlide = useCallback(() => {
    const el = scroller.current;
    const g = glideRef.current;
    if (!el || !g) return;
    const { y } = g.sample();
    if (y === 0) return;
    g.to(0, { instant: true });
    el.scrollTop -= y;
  }, []);

  const prevActive = useRef(active);
  // Layout effect: the glide starts in the same frame as the line look flip, not one paint later.
  useLayoutEffect(() => {
    // A jump back or past the next line is a seek (scrubber, keys, lock screen): follow the new spot
    // even if the user had scrolled away, instead of waiting out RESUME_MS.
    const jumped = active < prevActive.current || active > prevActive.current + 1;
    prevActive.current = active;
    if (jumped && !followingRef.current) {
      window.clearTimeout(resumeTimer.current);
      setFollowing(true);
    }
    if (followingRef.current) scrollToActive(active, false);
  }, [active, scrollToActive, setFollowing]);

  // Placed without motion on open, and again when the end padding is re-measured (it is a layout
  // effect too, so its first measure lands after this view's first placement).
  useLayoutEffect(() => {
    if (followingRef.current) scrollToActive(activeIndex(lines, currentLyricTime(delayRef.current)), true);
  }, [lines, pad, scrollToActive]);

  useEffect(
    () => () => {
      window.clearTimeout(resumeTimer.current);
      glideRef.current?.stop();
    },
    [],
  );

  const onUserScroll = useCallback(() => {
    releaseGlide();
    setFollowing(false);
    window.clearTimeout(resumeTimer.current);
    resumeTimer.current = window.setTimeout(() => {
      setFollowing(true);
      scrollToActive(activeIndex(lines, currentLyricTime(delayRef.current)), false);
    }, RESUME_MS);
  }, [lines, scrollToActive, setFollowing, releaseGlide]);

  const backToCurrent = () => {
    window.clearTimeout(resumeTimer.current);
    setFollowing(true);
    scrollToActive(active, false);
  };

  const seekTo = useCallback(
    (lineTime: number) => {
      // Like Apple Music: a tapped line plays from there, also when paused or freshly relaunched.
      const t = seekPositionFor(lineTime, currentLatency(), delayRef.current);
      if (isPassive()) {
        // Another device holds the session: seek it there. If it was paused, play moves playback to
        // this device, as the Play button does.
        transport.seek(t);
        if (!useConnect.getState().remote?.playing) transport.toggle();
      } else {
        const player = usePlayerStore.getState();
        player.seek(t);
        if (!player.playing) player.resume();
      }
      window.clearTimeout(resumeTimer.current);
      setFollowing(true);
    },
    [setFollowing],
  );
  const register = useCallback((i: number, el: HTMLButtonElement | null) => {
    lineRefs.current[i] = el;
  }, []);

  const sizes = useMemo(() => (compact ? 'text-sub' : 'text-title'), [compact]);

  return (
    <div className={cn('relative h-full', className)}>
      <div
        ref={scroller}
        // A finger on the lyrics stops the follow animation, so nothing moves under a tap.
        onPointerDown={releaseGlide}
        onWheel={onUserScroll}
        onTouchMove={onUserScroll}
        onKeyDown={(e) => {
          if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)) onUserScroll();
          // Arrows scroll the lyrics here; keep them from reaching the global volume keys.
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.stopPropagation();
        }}
        className="h-full overflow-y-auto overscroll-contain px-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="list"
        aria-label="Lyrics"
      >
        <div ref={content} className="relative">
        <div style={{ height: pad }} aria-hidden="true" />
        {lines.map((line, i) => (
          <LyricLineRow
            key={i}
            index={i}
            t={line.t}
            text={line.text}
            state={i === active ? 'active' : i < active ? 'past' : 'future'}
            sizes={sizes}
            register={register}
            onSeek={seekTo}
          />
        ))}
        <SourceCredit source={source} synced />
        <div style={{ height: pad }} aria-hidden="true" />
        </div>
      </div>
      <TimingControl delay={delay} onChange={setDelay} />
      <AnimatePresence>
        {!following && (
          <motion.button
            type="button"
            onClick={backToCurrent}
            className="absolute bottom-4 left-1/2 min-h-11 -translate-x-1/2 rounded-full bg-fg px-5 text-caption font-semibold text-bg shadow-[0_6px_20px_rgb(0_0_0/0.4)]"
            initial={{ opacity: 0, y: reduce ? 0 : 12 }}
            animate={{ opacity: 1, y: 0, transition: reduce ? fadeFast : springs.bouncy }}
            exit={{ opacity: 0, transition: fadeFast }}
            whileTap={{ scale: 0.95 }}
          >
            Back to current line
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * Small timing nudge for the open track: lines in 0.25 s steps earlier or later, reset to 0.
 * Collapsed it is one 44 px chip (showing the nudge when there is one). Outside the lyrics list,
 * so its keys never reach the list's arrow-key handling.
 */
function TimingControl({ delay, onChange }: { delay: number; onChange: (next: number) => void }) {
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  useEffect(() => {
    // Closing puts focus back on the chip instead of dropping it on the page.
    if (!open && closed.current) chipRef.current?.focus();
    closed.current = open;
  }, [open]);
  const label = formatDelay(delay);
  const chip = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-caption font-semibold tabular-nums';
  if (!open) {
    return (
      <Pressable
        ref={chipRef}
        aria-label={label ? `Lyrics timing ${label}. Adjust` : 'Adjust lyrics timing'}
        aria-expanded={false}
        title="Lyrics timing"
        onClick={() => setOpen(true)}
        className={cn(chip, 'absolute right-3 top-[10%] bg-elevated/85 px-2 text-fg-2 hover:text-fg', label && 'text-fg')}
      >
        {label || <Icon name="clock" size={18} />}
      </Pressable>
    );
  }
  return (
    <div
      role="group"
      aria-label="Lyrics timing"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault(); // the modal layer leaves an Escape alone once a child handled it
          e.stopPropagation();
          setOpen(false);
        }
      }}
      className="absolute right-3 top-[10%] flex items-center rounded-full bg-elevated/95 text-fg shadow-[0_6px_20px_rgb(0_0_0/0.35)]"
    >
      <Pressable aria-label="Show lyrics earlier" title="Earlier" onClick={() => onChange(stepDelay(delay, -1))} className={chip}>
        {'\u2212'}
      </Pressable>
      <Pressable
        aria-label={delay ? `Reset lyrics timing (now ${label})` : 'Lyrics timing in sync'}
        title="Reset"
        onClick={() => onChange(0)}
        className={cn(chip, 'min-w-14 px-1', !delay && 'text-fg-3')}
      >
        {label || '0s'}
      </Pressable>
      <Pressable aria-label="Show lyrics later" title="Later" onClick={() => onChange(stepDelay(delay, 1))} className={chip}>
        +
      </Pressable>
      <Pressable aria-label="Done adjusting timing" autoFocus onClick={() => setOpen(false)} className={cn(chip, 'text-fg-2')}>
        <Icon name="close" size={16} />
      </Pressable>
    </div>
  );
}
