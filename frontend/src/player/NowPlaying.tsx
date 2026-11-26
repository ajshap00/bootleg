import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useDragControls, useIsPresent, useMotionValue } from 'motion/react';
import type { PanInfo } from 'motion/react';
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
import { useBackToClose } from '../ui/useBackToClose';
import { useSheetSlide, useTouchDismiss } from '../ui/useSheetSlide';
import { LikeButton } from '../features/tracks/LikeButton';
import { LyricsView } from '../features/lyrics';
import { lyricsParams } from '../features/lyrics/params';
import { pickerStore } from '../features/playlists/pickerStore';
import type { Track } from '../api/types';
import { ArtworkCrossfade } from './ArtworkBackdrop';
import type { ArtworkColors } from './color';
import { NextButton, PlayPauseButton, PlayerToggle, PrevButton, RepeatButton, ShuffleButton } from './Controls';
import { useNowPlayingUi } from './nowPlayingStore';
import { LyricLineCard, NowPlayingCards, useSyncedLines } from './NowPlayingCards';
import { useIsDesktop } from '../layout/useMediaQuery';
import { Queue } from './Queue';
import { Scrubber } from './Scrubber';
import { ContextLink, TrackArtistLink, TrackTitleLink } from './TrackLinks';
import { ExplicitBadge } from '../ui/ExplicitBadge';
import { SleepIndicator, SleepRow, SleepTimerPicker } from './SleepTimerControls';
import { useDisplayTrack } from './connect';
import { useSkipCarousel } from './skipCarousel';
import { ConnectStatus, DevicesButton } from './ConnectUi';

const DISMISS_OFFSET = 130;
const DISMISS_VELOCITY = 550;
const FADE_MASK = 'linear-gradient(to bottom, transparent 0, #000 9%, #000 88%, transparent 100%)';
const ENTER_EASE = `cubic-bezier(${easings.out.join(',')})`;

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
  // Back closes the overlay (the exit slide runs), not the page behind it.
  useBackToClose(
    open && !!track,
    () => useNowPlayingUi.getState().setOpen(false),
    () => {
      if (track) useNowPlayingUi.getState().setOpen(true);
    },
  );
  return createPortal(<AnimatePresence>{open && track && <Overlay />}</AnimatePresence>, document.body);
}

function Overlay() {
  const setOpen = useNowPlayingUi((s) => s.setOpen);
  const track = useDisplayTrack();
  const reduce = useIsReducedMotion();
  const controls = useDragControls();
  // The finger drives this value (drag, art touch); releases, the entrance and the close slide run as
  // compositor animations (WAAPI) on the root, so a busy main thread cannot stall them.
  const y = useMotionValue(0);
  // Phones show the queue in a glass sheet over the page (the artwork stays); desktop swaps the
  // artwork for the queue panel instead.
  const desktop = useIsDesktop();
  const storeView = useNowPlayingUi((s) => s.view);
  // Anything that opens (or switches) a phone's overlay to the queue view gets the sheet instead:
  // the page keeps the artwork, and the store's view goes back to it before paint.
  const phoneQueueView = !desktop && storeView === 'queue';
  const view = phoneQueueView ? 'art' : storeView;
  const toggleView = useNowPlayingUi((s) => s.toggleView);
  const [moreOpen, setMoreOpen] = useState(false);
  const [sleepOpen, setSleepOpen] = useState(false);
  const overlayOpen = useNowPlayingUi((s) => s.open);
  const [queueOpen, setQueueOpen] = useState(false);
  if (phoneQueueView && !queueOpen) setQueueOpen(true);
  useLayoutEffect(() => {
    if (phoneQueueView) useNowPlayingUi.getState().toggleView('queue');
  }, [phoneQueueView]);
  const queueSheet = queueOpen && overlayOpen && !desktop;
  const toggleQueue = () => (desktop ? toggleView('queue') : setQueueOpen((o) => !o));

  const root = useRef<HTMLDivElement>(null);
  const sheet = useSheetSlide(root, y, {
    reduce,
    dismissOffset: DISMISS_OFFSET,
    dismissVelocity: DISMISS_VELOCITY,
    onDismissed: () => setOpen(false),
  });
  useLayoutEffect(() => {
    const el = root.current;
    // A tween, not a spring: an overshoot past 0 would bare the page under the bottom edge.
    if (!reduce && el) {
      sheet.play(
        el.animate([{ transform: `translateY(${window.innerHeight}px)` }, { transform: 'none' }], {
          duration: (durations.slow + 0.04) * 1000,
          easing: ENTER_EASE,
        }),
      );
    }
    // Mount only: a later reduced-motion flip must not replay the entrance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Presence, not mount: the overlay stays mounted while it slides away.
  // Focus the sheet itself, not its Close button: Space and Enter then play/pause instead of closing.
  useModalLayer(root, useIsPresent(), () => setOpen(false), { focus: 'container' });
  const { grab, release } = sheet;

  const onDragEnd = (_: PointerEvent, info: PanInfo) => release(info.offset.y, info.velocity.y);

  // The art view scrolls down to the cards; the queue and lyrics views own their scrolling, so the
  // page goes back to the top (before paint) whenever the view changes.
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (view !== 'art') scroller.current?.scrollTo({ top: 0 });
  }, [view]);
  const [artEl, setArtEl] = useState<HTMLDivElement | null>(null);
  useTouchDismiss(artEl, scroller, y, grab, release);
  useScrolledMask(scroller, view === 'art');

  if (!track) return null;

  const close = () => {
    if (reduce) return setOpen(false);
    sheet.grab();
    sheet.dismiss(0);
  };
  const startDrag = (e: React.PointerEvent) => {
    sheet.press();
    controls.start(e);
  };
  // Touch on the artwork goes through useTouchDismiss instead: there a swipe up scrolls to the cards.
  const startMouseDrag = (e: React.PointerEvent) => {
    if (e.pointerType !== 'touch' && (scroller.current?.scrollTop ?? 0) <= 0) startDrag(e);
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
      data-vt="now-playing"
      className="fixed inset-0 z-overlay overflow-hidden outline-none"
      exit={reduce ? { opacity: 0, transition: fadeFast } : { y: '100%', transition: springs.sheet }}
      // Its own compositing layer: drag, entrance and exit move it without repainting the page.
      style={{ y, willChange: 'transform' }}
      onDragStart={sheet.hold}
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
      <div className="relative mx-auto flex h-full w-full max-w-[520px] flex-col lg:max-w-[720px] phone-land:max-w-[900px] px-6 pt-safe pb-safe">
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
        {/* A phone on its side: art (or the queue/lyrics panel) left, controls right. */}
        <div className="relative flex h-full flex-col phone-land:flex-row phone-land:items-center phone-land:gap-6">
        {/* Art and the queue/lyrics panel swap with a crossfade and a short rise (no artwork morph). */}
        <AnimatePresence mode="popLayout" initial={false}>
        {view === 'art' ? (
          <motion.div
            key="art"
            ref={setArtEl}
            // Full-bleed: the carousel's neighbours enter at the screen edge.
            className="-mx-6 flex min-h-0 flex-1 flex-col items-center justify-center py-4 phone-land:mr-0 phone-land:min-w-0"
            data-np-drag=""
            onPointerDown={startMouseDrag}
            initial={{ opacity: 0, scale: reduce ? 1 : 0.94 }}
            animate={{ opacity: 1, scale: 1, transition: reduce ? fadeFast : springs.smooth }}
            exit={{ opacity: 0, scale: reduce ? 1 : 0.96, transition: fadeFast }}
          >
            <ArtWithLyricLine track={track} reduce={reduce} onOpenLyrics={openLyrics} />
          </motion.div>
        ) : (
          <motion.div
            key="panel"
            className="flex min-h-0 flex-1 flex-col pt-3 phone-land:min-w-0 phone-land:self-stretch"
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
          className="relative shrink-0 pt-3 pb-4 phone-land:min-w-0 phone-land:flex-1 phone-land:pt-0"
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
            {/* The bottom row has a fixed height, so the device line never moves the cover or
                overlaps the title or lyrics when another device takes over or hands back. */}
            <div className="flex min-w-0 flex-1 items-center justify-center gap-2 px-1">
              <ConnectStatus className="min-w-0" />
              <SleepIndicator />
            </div>
            <div className="flex items-center">
              {view !== 'art' && <LikeButton track={track} />}
              <IconButton icon="more" label="More" onClick={() => setMoreOpen(true)} />
              <PlayerToggle icon="queue" label="Queue" active={desktop ? view === 'queue' : queueSheet} onClick={toggleQueue} />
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
      {/* Closes with the overlay too (a ContextLink in it navigates away), so both slide off together. */}
      <Sheet open={queueSheet} onClose={() => setQueueOpen(false)} title="Queue" className="h-[78dvh] w-[calc(100%-24px)]" ownScroll clear>
        <Queue rowBg="" />
      </Sheet>
      <Sheet open={sleepOpen} onClose={() => setSleepOpen(false)} title="Sleep timer">
        <SleepTimerPicker onDone={() => setSleepOpen(false)} />
      </Sheet>
    </motion.div>
  );
}

/** Cover width with the lyric line under it (the line shares it). */
const ART_W_COMPACT = 'w-[min(100%,calc(100dvh-28rem),26rem)] phone-land:w-[min(100%,calc(100dvh-10rem))]';

/** The cover and, on mobile for songs with synced lyrics, the line being sung under it. */
function ArtWithLyricLine({ track, reduce, onOpenLyrics }: { track: Track; reduce: boolean; onOpenLyrics: () => void }) {
  const desktop = useIsDesktop();
  const synced = useSyncedLines(track);
  const videoId = lyricsParams(track)?.videoId;
  const lines = desktop ? null : synced;
  // While this song's lyrics load (undefined) the row keeps its state, so a skip between two songs
  // with synced lyrics leaves it open (blank until they land) and the cover does not move. It
  // opens or closes only once the song is known to have synced lyrics or not.
  const [open, setOpen] = useState(!!lines);
  if (lines !== undefined && open !== (lines !== null)) setOpen(lines !== null);
  return (
    <>
      <ArtCarousel reduce={reduce} compact={open} />
      {/* Opens under the cover for a song with synced lyrics, nudging it up (the column is centred); closes for one without. */}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="lyric-line"
            className="w-full shrink-0 overflow-hidden"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1, transition: reduce ? fadeFast : springs.smooth }}
            exit={{ height: 0, opacity: 0, transition: fadeFast }}
          >
            {/* Same width as the cover, so the line starts at its left edge. */}
            <div className="flex justify-center px-6 pt-5">
              <div className={ART_W_COMPACT}>
                {lines && videoId ? (
                  <LyricLineCard key={videoId} trackKey={videoId} lines={lines} onOpen={onOpenLyrics} />
                ) : (
                  // The line's two-line window, empty while the song's lyrics load.
                  <span className="block h-11" />
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/**
 * The artwork between its neighbours (skip carousel): a natively scrolling, snapping strip, so the
 * browser moves it (on iOS on the compositor, with native momentum) and vertical moves still scroll
 * the page or reach the dismiss. Slots are keyed by queue entry, so a skip moves the neighbour's
 * element (with its decoded image) into the centre instead of swapping a src. Neighbours load
 * eagerly, so the next and previous covers are ready before a swipe shows them. The strip reaches
 * past the art so the drop shadow is not clipped.
 */
function ArtCarousel({ reduce, compact }: { reduce: boolean; compact: boolean }) {
  const { slots, scroller } = useSkipCarousel(reduce);
  return (
    <div
      ref={scroller}
      className="no-scrollbar -mt-4 -mb-20 w-full shrink-0 snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain pt-4 pb-20"
    >
      <div className="relative flex">
        {slots.map((s) => (
          <div
            key={s.key}
            aria-hidden={s.pos !== 0 || undefined}
            className="flex w-full shrink-0 snap-start snap-always justify-center px-6"
          >
            <div
              className={cn(
                'aspect-square transition-[width] duration-300 ease-[var(--ease-out)]',
                // Room for the lyric line under the cover when the song has synced lyrics.
                compact ? ART_W_COMPACT : 'w-[min(100%,calc(100dvh-24rem),26rem)] phone-land:w-[min(100%,calc(100dvh-7rem))]',
                'lg:w-[min(100%,calc(100dvh-22rem),34rem)]',
              )}
            >
              <div className="size-full rounded-lg shadow-[0_24px_60px_rgb(0_0_0/0.5)]">
                <Artwork src={s.track.artworkUrl} shape="lg" className="size-full" priority />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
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
