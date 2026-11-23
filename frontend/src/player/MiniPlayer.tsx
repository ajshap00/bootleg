import { useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { fadeFast, springs, useIsReducedMotion } from '../design/motion';
import { Artwork } from '../ui/Artwork';
import { Icon } from '../ui/Icons';
import { Pressable } from '../ui/Pressable';
import { PlayPauseButton } from './Controls';
import { useNowPlayingUi } from './nowPlayingStore';
import { useProgress } from './progress';
import { TrackArtistLink, TrackTitleLink } from './TrackLinks';
import { usePlayerStore } from './store';

function ProgressLine() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const paint = () => {
      const { position, duration } = useProgress.getState();
      if (ref.current) ref.current.style.transform = `scaleX(${duration > 0 ? Math.min(1, position / duration) : 0})`;
    };
    paint();
    return useProgress.subscribe(paint);
  }, []);
  return (
    <div className="absolute inset-x-3 bottom-0 h-0.5 overflow-hidden rounded-full bg-white/12">
      <div ref={ref} className="h-full w-full origin-left bg-accent will-change-transform" style={{ transform: 'scaleX(0)' }} />
    </div>
  );
}

/** Mobile mini player: sits above the tab bar; tap opens Now Playing. */
export function MiniPlayer() {
  const track = usePlayerStore((s) => s.current?.track);
  const reduce = useIsReducedMotion();
  if (!track) return null;
  return (
    <motion.div
      // Sits inside the slot's blurred glass dock, so it uses the blur-free fill (no nested backdrop-filter).
      className="fill-glass relative mx-2 my-1 h-14 overflow-hidden rounded-md shadow-[var(--fill-edge),0_6px_20px_-10px_rgb(0_0_0/0.8)]"
      initial={{ opacity: 0, y: reduce ? 0 : 24 }}
      animate={{ opacity: 1, y: 0, transition: reduce ? fadeFast : springs.sheet }}
      exit={{ opacity: 0, y: reduce ? 0 : 24, transition: fadeFast }}
    >
      {/* Artwork-tinted sheen; --np-grad-1 follows the current track. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{ background: 'linear-gradient(90deg, rgb(var(--np-grad-1) / 0.55), transparent 75%)' }}
      />
      <div className="relative flex h-full items-center gap-1 pr-1 pl-2">
        {/* The open button fills the row behind the artwork and text; only the title and artist links sit above it. */}
        <div className="relative flex h-full min-w-0 flex-1 items-center gap-3">
          <Pressable
            aria-label={`Open Now Playing: ${track.title}`}
            pressScale={1}
            onClick={() => useNowPlayingUi.getState().setOpen(true)}
            className="absolute inset-0 rounded-sm"
          />
          <Artwork src={track.artworkUrl} shape="sm" size={40} priority className="pointer-events-none" />
          <span className="pointer-events-none relative flex min-w-0 flex-1 flex-col items-start text-left">
            <TrackTitleLink track={track} className="pointer-events-auto text-body font-semibold text-fg" />
            <TrackArtistLink track={track} className="pointer-events-auto text-caption text-fg-2" />
          </span>
        </div>
        <PlayPauseButton size="sm" />
        <Pressable
          aria-label="Next"
          onClick={() => usePlayerStore.getState().next(false)}
          className="inline-flex size-11 items-center justify-center text-fg"
        >
          <Icon name="next" size={22} />
        </Pressable>
      </div>
      <ProgressLine />
    </motion.div>
  );
}
