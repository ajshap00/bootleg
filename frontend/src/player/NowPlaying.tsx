import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, animate, motion, useDragControls, useIsPresent, useMotionValue } from 'motion/react';
import type { MotionValue, PanInfo } from 'motion/react';
import { fade, fadeFast, springs, useIsReducedMotion } from '../design/motion';
import { durations, easings } from '../design/tokens';
import { Artwork } from '../ui/Artwork';
import { IconButton } from '../ui/IconButton';
import { LabelChip } from '../ui/LabelChip';
import { Icon } from '../ui/Icons';
import { Pressable } from '../ui/Pressable';
import { Sheet } from '../ui/Sheet';
import { cn } from '../ui/cn';
import { useModalLayer } from '../ui/useModalLayer';
import { LikeButton } from '../features/tracks/LikeButton';
import { LyricsView } from '../features/lyrics';
import { pickerStore } from '../features/playlists/pickerStore';
import { ArtworkCrossfade } from './ArtworkBackdrop';
import type { ArtworkColors } from './color';
import { NextButton, PlayPauseButton, PlayerToggle, PrevButton, RepeatButton, ShuffleButton } from './Controls';
import { useNowPlayingUi } from './nowPlayingStore';
import { NowPlayingCards } from './NowPlayingCards';
import { Queue } from './Queue';
import { Scrubber } from './Scrubber';
import { ContextLink, TrackArtistLink, TrackTitleLink } from './TrackLinks';
import { ExplicitBadge } from '../ui/ExplicitBadge';
import { SleepIndicator, SleepRow, SleepTimerPicker } from './SleepTimerControls';
import { useDisplayPlaying, useDisplayTrack } from './connect';
import { useSkipCarousel } from './skipCarousel';
import { ConnectStatus, DevicesButton } from './ConnectUi';

const DISMISS_OFFSET = 130;
const DISMISS_VELOCITY = 550;
const FADE_MASK = 'linear-gradient(to bottom, transparent 0, #000 9%, #000 88%, transparent 100%)';
/** Centre-to-centre spacing of the art carousel's slots: a neighbour sits just past the screen edge, also while the art is scaled down for pause. */
const SLOT_OFFSET = 'calc(50% + 58vw + 8px)';
const slotDistance = (artWidth: number) => artWidth / 2 + window.innerWidth * 0.58 + 8;

const rgb = (c: readonly [number, number, number]) => `${c[0]} ${c[1]} ${c[2]}`;

function layerStyle(c: ArtworkColors): React.CSSProperties {
  // Backdrop shades: dark enough for white text.
  const d = c.dominant.map((v) => Math.round(v * 0.8)) as unknown as [number, number, number];
  const s = c.secondary.map((v) => Math.round(v * 0.5)) as unknown as [number, number, number];
  return {
    background: `radial-gradient(120% 70% at 50% 0%, rgb(${rgb(d)} / 1) 0%, rgb(${rgb(s)} / 0.9) 55%, transparent 100%)`,
  };
}

function GradientBackground() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-bg">
      <ArtworkCrossfade layerStyle={layerStyle} />
      <div className="absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-bg/70" />
    </div>
  );
}

/** Full-screen overlay. Opened from the mini player or bar; swipe down to dismiss. */
export function NowPlaying() {
  const open = useNowPlayingUi((s) => s.open);
  const track = useDisplayTrack();
  return createPortal(<AnimatePresence>{open && track && <Overlay />}</AnimatePresence>, document.body);
}

function Overlay() {
  const setOpen = useNowPlayingUi((s) => s.setOpen);
  const track = useDisplayTrack();
  const playing = useDisplayPlaying();
  const reduce = useIsReducedMotion();
  const controls = useDragControls();
  // Starts below the viewport and glides up on mount; drag and exit drive the same value.
  const y = useMotionValue(reduce ? 0 : window.innerHeight);
  const view = useNowPlayingUi((s) => s.view);
  const toggleView = useNowPlayingUi((s) => s.toggleView);
  const [moreOpen, setMoreOpen] = useState(false);
  const [sleepOpen, setSleepOpen] = useState(false);

  useEffect(() => {
    // A tween, not a spring: an overshoot past 0 would bare the page under the bottom edge.
    if (!reduce) animate(y, 0, { duration: durations.slow + 0.04, ease: easings.out });
    // Mount only: a later reduced-motion flip must not replay the entrance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const root = useRef<HTMLDivElement>(null);
  // Presence, not mount: the overlay stays mounted while it slides away.
  // Focus the sheet itself, not its Close button: Space and Enter then play/pause instead of closing.
  useModalLayer(root, useIsPresent(), () => setOpen(false), { focus: 'container' });

  // No bottom constraint, so release never starts a snap-back: the finger's velocity goes straight
  // into the spring. A dismiss slides the sheet off first and closes after, so the app's re-render
  // on close (mini player, page underneath) never lands in the middle of the slide.
  const release = (offset: number, velocity: number) => {
    if (offset <= DISMISS_OFFSET && velocity <= DISMISS_VELOCITY) {
      animate(y, 0, reduce ? fadeFast : { ...springs.sheet, velocity });
    } else if (reduce) {
      setOpen(false);
    } else {
      const off = window.innerHeight;
      void animate(y, off, { ...springs.sheet, velocity, restDelta: 1 }).then(() => {
        // A new grab can stop the slide part-way; the sheet then stays with the finger.
        if (y.get() >= off - 2) setOpen(false);
      });
    }
  };
  const onDragEnd = (_: PointerEvent, info: PanInfo) => release(info.offset.y, info.velocity.y);

  // The art view scrolls down to the cards; the queue and lyrics views own their scrolling, so the
  // page goes back to the top (before paint) whenever the view changes.
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (view !== 'art') scroller.current?.scrollTo({ top: 0 });
  }, [view]);
  const [artEl, setArtEl] = useState<HTMLDivElement | null>(null);
  const swipe = useRef<ArtSwipe | null>(null);
  useArtTouch(artEl, scroller, y, release, swipe);
  useScrolledMask(scroller, view === 'art');

  if (!track) return null;

  const close = () => setOpen(false);
  const startDrag = (e: React.PointerEvent) => controls.start(e);
  // Touch on the artwork goes through useTouchDismiss instead: there a swipe up scrolls to the cards.
  const startMouseDrag = (e: React.PointerEvent) => {
    if (e.pointerType !== 'touch' && (scroller.current?.scrollTop ?? 0) <= 0) controls.start(e);
  };
  const openLyrics = () => {
    scroller.current?.scrollTo({ top: 0 });
    toggleView('lyrics');
  };


  return (
    <motion.div
      ref={root}
      role="dialog"
      aria-label="Now Playing"
      aria-modal="true"
      className="fixed inset-0 z-overlay overflow-hidden outline-none"
      exit={reduce ? { opacity: 0, transition: fadeFast } : { y: '100%', transition: springs.sheet }}
      // Its own compositing layer: drag, entrance and exit move it without repainting the page.
      style={{ y, willChange: 'transform' }}
      drag="y"
      dragControls={controls}
      dragListener={false}
      dragConstraints={{ top: 0 }}
      dragElastic={{ top: 0.08, bottom: 1 }}
      dragMomentum={false}
      onDragEnd={onDragEnd}
    >
      {/* Only this layer fades in: the root and the shared artwork inside it never carry opacity. */}
      <motion.div
        className="absolute inset-0"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: reduce ? fadeFast : fade }}
      >
        <GradientBackground />
      </motion.div>
      <div className="relative mx-auto flex h-full w-full max-w-[520px] flex-col lg:max-w-[720px] px-6 pt-safe pb-safe">
        <div className="flex shrink-0 items-center justify-between pt-2" onPointerDown={startDrag} style={{ touchAction: 'none' }}>
          <IconButton icon="chevron-down" label="Close Now Playing" onClick={close} onPointerDown={(e) => e.stopPropagation()} />
          <div className="min-w-0 px-2 text-center">
            <div className="text-micro font-semibold tracking-wide text-fg-2 uppercase">Playing from</div>
            <ContextLink fallback="Your queue" closeOverlay className="text-caption font-semibold text-fg" />
          </div>
          <span className="size-11" />
        </div>

        {/* The first screen is exactly what fits (art or panel, then the controls); in the art view
            the lyrics, artist and credits cards follow below the fold. */}
        <div
          ref={scroller}
          className={cn('-mx-6 min-h-0 flex-1 px-6 [scrollbar-width:none]', view === 'art' ? 'overflow-y-auto overscroll-y-contain data-scrolled:[mask-image:linear-gradient(to_bottom,transparent,black_24px)]' : 'overflow-hidden')}
        >
        <div className="relative flex h-full flex-col">
        {/* Art and the queue/lyrics panel swap with a crossfade and a short rise (no artwork morph). */}
        <AnimatePresence mode="popLayout" initial={false}>
        {view === 'art' ? (
          <motion.div
            key="art"
            ref={setArtEl}
            // Full-bleed and clipped sideways: the carousel's neighbours enter at the screen edge, and
            // the clip keeps the moving strip from repainting the controls it would overlap.
            className="-mx-6 flex min-h-0 flex-1 items-center justify-center overflow-x-clip px-6 py-4"
            data-np-drag=""
            onPointerDown={startMouseDrag}
            style={{ touchAction: 'pan-y' }}
            initial={{ opacity: 0, scale: reduce ? 1 : 0.94 }}
            animate={{ opacity: 1, scale: 1, transition: reduce ? fadeFast : springs.smooth }}
            exit={{ opacity: 0, scale: reduce ? 1 : 0.96, transition: fadeFast }}
          >
            <ArtCarousel playing={playing} reduce={reduce} swipeRef={swipe} />
          </motion.div>
        ) : (
          <motion.div
            key="panel"
            className="flex min-h-0 flex-1 flex-col pt-3"
            initial={{ opacity: 0, y: reduce ? 0 : 24 }}
            animate={{ opacity: 1, y: 0, transition: reduce ? fadeFast : springs.smooth }}
            exit={{ opacity: 0, y: reduce ? 0 : 12, transition: fadeFast }}
          >
            <div className="flex shrink-0 items-center gap-3 pb-2" onPointerDown={startDrag} style={{ touchAction: 'none' }}>
              <Artwork src={track.artworkUrl} shape="sm" size={52} priority />
              <div className="flex min-w-0 flex-col items-start">
                <TrackTitleLink track={track} closeOverlay className="text-body font-bold text-fg" />
                <TrackArtistLink track={track} closeOverlay className="text-caption text-fg-2" />
              </div>
            </div>
            <motion.div
              key={view}
              className={
                view === 'queue'
                  ? 'min-h-0 flex-1 overflow-hidden rounded-lg bg-elevated/90'
                  : '-mx-6 min-h-0 flex-1 overflow-hidden'
              }
              style={view === 'lyrics' ? { maskImage: FADE_MASK, WebkitMaskImage: FADE_MASK } : undefined}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: fadeFast }}
            >
              {view === 'queue' ? <Queue rowBg="bg-elevated" /> : <LyricsView />}
            </motion.div>
          </motion.div>
        )}
        </AnimatePresence>

        <motion.div
          className="shrink-0 pt-3 pb-4"
          initial={{ opacity: 0, y: reduce ? 0 : 20 }}
          animate={{ opacity: 1, y: 0, transition: reduce ? fadeFast : { ...springs.sheet, delay: 0.05 } }}
        >
          <AnimatePresence initial={false}>
          {view === 'art' && (
            <motion.div
              key="title"
              className="flex items-center gap-2 overflow-hidden"
              initial={{ opacity: 0, height: 0, marginBottom: 0 }}
              animate={{ opacity: 1, height: 'auto', marginBottom: 8, transition: reduce ? fadeFast : springs.smooth }}
              exit={{ opacity: 0, height: 0, marginBottom: 0, transition: fadeFast }}
            >
              {/* Keyed by track: a skip fades the new title in over the same box, so nothing reflows. */}
              <motion.div
                key={track.id}
                className="flex min-w-0 flex-1 flex-col items-start"
                initial={reduce ? false : { opacity: 0 }}
                animate={{ opacity: 1, transition: fadeFast }}
              >
                <div className="flex max-w-full items-center gap-2">
                  <TrackTitleLink track={track} closeOverlay className="-my-1 min-w-0 py-1 text-title font-bold text-fg" />
                  <ExplicitBadge explicit={track.explicit} size="md" />
                </div>
                <div className="flex max-w-full items-center gap-2">
                  <TrackArtistLink track={track} closeOverlay className="-my-1.5 min-w-0 py-1.5 text-sub text-fg-2" />
                  {track.labels.slice(0, 2).map((l) => (
                    <LabelChip key={l} label={l} />
                  ))}
                </div>
              </motion.div>
              <LikeButton track={track} size={26} className="shrink-0" />
            </motion.div>
          )}
          </AnimatePresence>
          <ConnectStatus className="mb-1" />
          <Scrubber showTimes />
          <div className="mt-1 flex items-center justify-between">
            <ShuffleButton />
            <PrevButton iconSize={30} />
            <PlayPauseButton size="lg" />
            <NextButton iconSize={30} />
            <RepeatButton />
          </div>
          <div className="mt-2 flex items-center justify-between">
            <div className="flex items-center">
              <PlayerToggle icon="lyrics" label="Lyrics" active={view === 'lyrics'} onClick={() => toggleView('lyrics')} />
              <DevicesButton />
            </div>
            <SleepIndicator />
            <div className="flex items-center">
              {view !== 'art' && <LikeButton track={track} />}
              <IconButton icon="more" label="More" onClick={() => setMoreOpen(true)} />
              <PlayerToggle icon="queue" label="Queue" active={view === 'queue'} onClick={() => toggleView('queue')} />
            </div>
          </div>
        </motion.div>
        </div>
        {view === 'art' && <NowPlayingCards track={track} onOpenLyrics={openLyrics} inOverlay className="pb-6" />}
        </div>
      </div>
      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title={track.title}>
        <ul className="px-2 pb-4">
          <li>
            <Pressable
              pressScale={0.98}
              onClick={() => {
                setMoreOpen(false);
                pickerStore.getState().open([track]);
              }}
              className="flex min-h-12 w-full items-center gap-4 rounded-md px-4 text-left text-body font-medium text-fg hover:bg-white/5"
            >
              <Icon name="plus" size={20} />
              Add to playlist…
            </Pressable>
          </li>
          <li>
            <SleepRow
              onClick={() => {
                setMoreOpen(false);
                setSleepOpen(true);
              }}
            />
          </li>
        </ul>
      </Sheet>
      <Sheet open={sleepOpen} onClose={() => setSleepOpen(false)} title="Sleep timer">
        <SleepTimerPicker onDone={() => setSleepOpen(false)} />
      </Sheet>
    </motion.div>
  );
}

interface ArtSwipe {
  grab: () => boolean;
  /** Finger offset in screen px since the swipe locked. */
  drag: (dx: number) => void;
  release: () => void;
}

/**
 * The artwork between its neighbours (skip carousel). The strip is its own layer and moves by
 * transform only; slots are keyed by queue entry, so a skip moves the neighbour's element (with
 * its decoded image) into the centre instead of swapping a src. Neighbours load eagerly, so the
 * next and previous covers are ready before a swipe shows them.
 */
function ArtCarousel({ playing, reduce, swipeRef }: { playing: boolean; reduce: boolean; swipeRef: RefObject<ArtSwipe | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const scale = useMotionValue(1);
  const carousel = useSkipCarousel(reduce, () => slotDistance(box.current?.offsetWidth ?? 0));
  useLayoutEffect(() => {
    swipeRef.current = {
      grab: carousel.grab,
      // The strip sits inside the pause scale-down: divide it out so the art stays under the finger.
      drag: (dx) => carousel.drag(dx / (scale.get() || 1)),
      release: () => carousel.release(carousel.x.getVelocity()),
    };
  });
  return (
    <motion.div
      ref={box}
      style={{ scale }}
      animate={{ scale: playing ? 1 : 0.86 }}
      transition={reduce ? fadeFast : springs.smooth}
      className="relative aspect-square w-[min(100%,calc(100dvh-24rem),26rem)] lg:w-[min(100%,calc(100dvh-22rem),34rem)]"
    >
      <motion.div className="absolute inset-0 will-change-transform" style={{ x: carousel.x }}>
        {carousel.slots.map((s) => (
          <div
            key={s.key}
            aria-hidden={s.pos !== 0 || undefined}
            className="absolute inset-0 rounded-lg shadow-[0_24px_60px_rgb(0_0_0/0.5)]"
            style={s.pos === 0 ? undefined : { translate: `calc(${s.pos} * ${SLOT_OFFSET}) 0` }}
          >
            <Artwork src={s.track.artworkUrl} shape="lg" className="size-full" priority />
          </div>
        ))}
      </motion.div>
    </motion.div>
  );
}

/**
 * The top-edge fade on the art view's scroller, only once it has scrolled: a mask costs a layer
 * on every frame, and at the top there is nothing under the edge to fade.
 */
function useScrolledMask(scroller: RefObject<HTMLDivElement | null>, active: boolean) {
  useEffect(() => {
    const el = scroller.current;
    if (!el || !active) return;
    const sync = () => el.toggleAttribute('data-scrolled', el.scrollTop > 0);
    sync();
    el.addEventListener('scroll', sync, { passive: true });
    return () => {
      el.removeEventListener('scroll', sync);
      el.removeAttribute('data-scrolled');
    };
  }, [scroller, active]);
}

/**
 * Touch gestures on the artwork, settled on the first move (the only one whose default can still
 * be prevented): sideways swipes the skip carousel; down from the top of the page dismisses; any
 * other move (up, or down once scrolled) is left to native scrolling. From the lock on the finger
 * drives the sheet or the strip, measured from where it locked so nothing jumps by the slop.
 * Listening on the art only keeps the non-passive touchmove off the cards' scrolling.
 */
function useArtTouch(
  art: HTMLDivElement | null,
  scroller: RefObject<HTMLDivElement | null>,
  y: MotionValue<number>,
  release: (offset: number, velocity: number) => void,
  swipe: RefObject<ArtSwipe | null>,
) {
  const releaseRef = useRef(release);
  useLayoutEffect(() => {
    releaseRef.current = release;
  });
  useEffect(() => {
    if (!art) return;
    let start: { x: number; y: number; top: boolean } | null = null;
    let mode: 'x' | 'y' | null = null;
    let origin = 0;
    const onStart = (e: TouchEvent) => {
      if (mode) return; // a second finger mid-drag must not strand the sheet or the strip
      const t = e.touches[0];
      start = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY, top: (scroller.current?.scrollTop ?? 0) <= 0 } : null;
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!start || !t) return;
      if (!mode) {
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        if (e.cancelable && Math.abs(dx) > Math.abs(dy) && swipe.current?.grab()) {
          mode = 'x';
          origin = t.clientX;
        } else if (e.cancelable && dy > 0 && Math.abs(dx) <= dy && start.top) {
          mode = 'y';
          origin = t.clientY;
          y.stop();
        } else {
          start = null;
          return;
        }
      }
      e.preventDefault();
      if (mode === 'y') y.set(Math.max(0, t.clientY - origin));
      else swipe.current?.drag(t.clientX - origin);
    };
    const onEnd = () => {
      if (mode === 'y') releaseRef.current(y.get(), y.getVelocity());
      else if (mode === 'x') swipe.current?.release();
      start = null;
      mode = null;
    };
    art.addEventListener('touchstart', onStart, { passive: true });
    art.addEventListener('touchmove', onMove, { passive: false });
    art.addEventListener('touchend', onEnd);
    art.addEventListener('touchcancel', onEnd);
    return () => {
      art.removeEventListener('touchstart', onStart);
      art.removeEventListener('touchmove', onMove);
      art.removeEventListener('touchend', onEnd);
      art.removeEventListener('touchcancel', onEnd);
    };
  }, [art, scroller, y, swipe]);
}
