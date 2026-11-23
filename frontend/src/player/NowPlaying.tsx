import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, animate, motion, useDragControls, useMotionValue } from 'motion/react';
import type { PanInfo } from 'motion/react';
import { ambient, fade, fadeFast, springs, useIsReducedMotion } from '../design/motion';
import { Artwork } from '../ui/Artwork';
import { IconButton } from '../ui/IconButton';
import { LabelChip } from '../ui/LabelChip';
import { Icon } from '../ui/Icons';
import { Pressable } from '../ui/Pressable';
import { Sheet } from '../ui/Sheet';
import { LikeButton } from '../features/tracks/LikeButton';
import { LyricsView } from '../features/lyrics';
import { pickerStore } from '../features/playlists/pickerStore';
import { useArtworkColors } from './color';
import type { ArtworkColors } from './color';
import { NextButton, PlayPauseButton, PrevButton, RepeatButton, ShuffleButton } from './Controls';
import { useNowPlayingUi } from './nowPlayingStore';
import { Queue } from './Queue';
import { Scrubber } from './Scrubber';
import { ContextLink, TrackArtistLink, TrackTitleLink } from './TrackLinks';
import { SleepIndicator, SleepRow, SleepTimerPicker } from './SleepTimerControls';
import { usePlayerStore } from './store';

const DISMISS_OFFSET = 130;
const DISMISS_VELOCITY = 550;
const FADE_MASK = 'linear-gradient(to bottom, transparent 0, #000 9%, #000 88%, transparent 100%)';

type View = 'art' | 'queue' | 'lyrics';

const rgb = (c: readonly [number, number, number]) => `${c[0]} ${c[1]} ${c[2]}`;

function layerStyle(c: ArtworkColors): React.CSSProperties {
  // Backdrop shades: dark enough for white text.
  const d = c.dominant.map((v) => Math.round(v * 0.8)) as unknown as [number, number, number];
  const s = c.secondary.map((v) => Math.round(v * 0.5)) as unknown as [number, number, number];
  return {
    background: `radial-gradient(120% 70% at 50% 0%, rgb(${rgb(d)} / 1) 0%, rgb(${rgb(s)} / 0.9) 55%, transparent 100%)`,
  };
}

/** Two stacked gradient layers; a new artwork fades the other layer in, so only opacity animates. */
function GradientBackground() {
  const colors = useArtworkColors((s) => s.colors);
  const reduce = useIsReducedMotion();
  const [state, setState] = useState(() => ({ layers: [colors, colors] as ArtworkColors[], front: 0, key: colors.key }));
  if (state.key !== colors.key) {
    const back = 1 - state.front;
    const layers = state.layers.slice();
    layers[back] = colors;
    setState({ layers, front: back, key: colors.key });
  }
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-bg">
      {state.layers.map((c, i) => (
        <motion.div
          key={i}
          className="absolute inset-0"
          style={layerStyle(c)}
          initial={false}
          animate={{ opacity: state.front === i ? 1 : 0 }}
          transition={reduce ? fadeFast : ambient}
        />
      ))}
      <div className="absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-bg/70" />
    </div>
  );
}

/** Full-screen overlay. Opened from the mini player or bar; swipe down to dismiss. */
export function NowPlaying() {
  const open = useNowPlayingUi((s) => s.open);
  const current = usePlayerStore((s) => s.current);
  return createPortal(<AnimatePresence>{open && current && <Overlay />}</AnimatePresence>, document.body);
}

function Overlay() {
  const setOpen = useNowPlayingUi((s) => s.setOpen);
  const track = usePlayerStore((s) => s.current?.track);
  const playing = usePlayerStore((s) => s.playing);
  const reduce = useIsReducedMotion();
  const controls = useDragControls();
  const y = useMotionValue(0);
  const [view, setView] = useState<View>('art');
  const [moreOpen, setMoreOpen] = useState(false);
  const [sleepOpen, setSleepOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);

  if (!track) return null;

  const close = () => setOpen(false);
  // No bottom constraint, so release never starts a snap-back: a dismiss hands the
  // finger's velocity straight to the exit spring, a cancel springs home from it.
  const onDragEnd = (_: PointerEvent, info: PanInfo) => {
    if (info.offset.y > DISMISS_OFFSET || info.velocity.y > DISMISS_VELOCITY) close();
    else animate(y, 0, reduce ? fadeFast : { ...springs.sheet, velocity: info.velocity.y });
  };
  const startDrag = (e: React.PointerEvent) => controls.start(e);

  const toggleView = (v: View) => setView((cur) => (cur === v ? 'art' : v));

  return (
    <motion.div
      role="dialog"
      aria-label="Now Playing"
      aria-modal="true"
      data-fullbleed
      className="fixed inset-0 z-overlay overflow-hidden"
      exit={reduce ? { opacity: 0, transition: fadeFast } : { y: '100%', transition: springs.sheet }}
      style={{ y }}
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

        {view === 'art' ? (
          <div className="flex min-h-0 flex-1 items-center justify-center py-4" onPointerDown={startDrag} style={{ touchAction: 'none' }}>
            <motion.div
              animate={{ scale: playing ? 1 : 0.86 }}
              transition={reduce ? fadeFast : springs.smooth}
              className="aspect-square w-[min(100%,calc(100dvh-24rem),26rem)] lg:w-[min(100%,calc(100dvh-22rem),34rem)] shadow-[0_24px_60px_rgb(0_0_0/0.5)]"
            >
              <Artwork src={track.artworkUrl} shape="lg" layoutId="art-nowplaying" className="size-full" priority />
            </motion.div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col pt-3">
            <div className="flex shrink-0 items-center gap-3 pb-2" onPointerDown={startDrag} style={{ touchAction: 'none' }}>
              <Artwork src={track.artworkUrl} shape="sm" size={52} layoutId="art-nowplaying" priority />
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
          </div>
        )}

        <motion.div
          className="shrink-0 pt-3 pb-4"
          initial={{ opacity: 0, y: reduce ? 0 : 20 }}
          animate={{ opacity: 1, y: 0, transition: reduce ? fadeFast : { ...springs.sheet, delay: 0.05 } }}
        >
          {view === 'art' && (
            <div className="mb-2 flex items-center gap-2">
              <div className="flex min-w-0 flex-1 flex-col items-start">
                <TrackTitleLink track={track} closeOverlay className="-my-1 py-1 text-title font-bold text-fg" />
                <div className="flex max-w-full items-center gap-2">
                  <TrackArtistLink track={track} closeOverlay className="-my-1.5 min-w-0 py-1.5 text-sub text-fg-2" />
                  {track.labels.slice(0, 2).map((l) => (
                    <LabelChip key={l} label={l} />
                  ))}
                </div>
              </div>
              <LikeButton track={track} size={26} className="shrink-0" />
            </div>
          )}
          <Scrubber showTimes />
          <div className="mt-1 flex items-center justify-between">
            <ShuffleButton />
            <PrevButton iconSize={30} />
            <PlayPauseButton size="lg" />
            <NextButton iconSize={30} />
            <RepeatButton />
          </div>
          <div className="mt-2 flex items-center justify-between">
            <IconButton icon="lyrics" label="Lyrics" active={view === 'lyrics'} className={view === 'lyrics' ? 'bg-white/12' : undefined} onClick={() => toggleView('lyrics')} />
            <SleepIndicator />
            <div className="flex items-center">
              {view !== 'art' && <LikeButton track={track} />}
              <IconButton icon="more" label="More" onClick={() => setMoreOpen(true)} />
              <IconButton icon="queue" label="Queue" active={view === 'queue'} className={view === 'queue' ? 'bg-white/12' : undefined} onClick={() => toggleView('queue')} />
            </div>
          </div>
        </motion.div>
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
