import { useEffect, useRef } from "react";
import { animate, motion, useMotionValue } from "motion/react";
import type { PanInfo } from "motion/react";
import { fadeFast, springs, useIsReducedMotion } from "../design/motion";
import { Artwork } from "../ui/Artwork";
import { Icon } from "../ui/Icons";
import { Pressable } from "../ui/Pressable";
import { PlayPauseButton } from "./Controls";
import { useNowPlayingUi } from "./nowPlayingStore";
import {
  getDisplayProgress,
  subscribeDisplayProgress,
  transport,
  useConnect,
  useDisplayTrack,
  usePassive,
} from "./connect";
import { ConnectStatus } from "./ConnectUi";

function ProgressLine() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const paint = () => {
      const { position, duration } = getDisplayProgress();
      if (ref.current)
        ref.current.style.transform = `scaleX(${duration > 0 ? Math.min(1, position / duration) : 0})`;
    };
    paint();
    return subscribeDisplayProgress(paint);
  }, []);
  return (
    <div className="absolute inset-x-3 bottom-0 h-0.5 overflow-hidden rounded-full bg-white/12">
      <div
        ref={ref}
        className="h-full w-full origin-left bg-accent will-change-transform"
        style={{ transform: "scaleX(0)" }}
      />
    </div>
  );
}

// A swipe commits past this distance (px) or this speed (px/s).
const SWIPE_OFFSET = 60;
const SWIPE_VELOCITY = 450;

/** Mobile mini player: sits above the tab bar. Tap or swipe up opens Now Playing; swipe left/right skips. */
export function MiniPlayer() {
  const track = useDisplayTrack();
  const passive = usePassive();
  const tapToPlay = useConnect((c) => c.tapToPlay);
  const reduce = useIsReducedMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  // A drag ends with a click on the open button underneath; this swallows that click.
  const dragged = useRef(false);
  if (!track) return null;

  const open = () => useNowPlayingUi.getState().setOpen(true);
  const onDragEnd = (_: PointerEvent, info: PanInfo) => {
    window.setTimeout(() => (dragged.current = false), 0);
    const { offset, velocity } = info;
    animate(y, 0, springs.snappy);
    if (Math.abs(offset.y) > Math.abs(offset.x)) {
      animate(x, 0, springs.snappy);
      if (offset.y < -SWIPE_OFFSET / 2 || velocity.y < -SWIPE_VELOCITY) open();
      return;
    }
    const dir =
      offset.x < -SWIPE_OFFSET || velocity.x < -SWIPE_VELOCITY
        ? -1
        : offset.x > SWIPE_OFFSET || velocity.x > SWIPE_VELOCITY
          ? 1
          : 0;
    if (dir === 0) {
      animate(x, 0, springs.snappy);
      return;
    }
    if (dir < 0) transport.next();
    else transport.prev();
    if (reduce) {
      x.set(0);
      return;
    }
    // The old track slides off; the new one slides in from the opposite side.
    void animate(x, dir * 360, { duration: 0.14, ease: "easeIn" }).then(() => {
      x.set(-dir * 80);
      animate(x, 0, springs.smooth);
    });
  };
  return (
    <motion.div
      // Sits inside the slot's blurred glass dock, so it uses the blur-free fill (no nested backdrop-filter).
      className="fill-glass relative mx-2 my-1 h-14 overflow-hidden rounded-md shadow-[var(--fill-edge),0_6px_20px_-10px_rgb(0_0_0/0.8)]"
      initial={{ opacity: 0, y: reduce ? 0 : 48 }}
      animate={{
        opacity: 1,
        y: 0,
        transition: reduce ? fadeFast : springs.sheet,
      }}
      exit={{ opacity: 0, y: reduce ? 0 : 48, transition: fadeFast }}
    >
      {/* Artwork-tinted sheen; --np-grad-1 follows the current track. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(90deg, rgb(var(--np-grad-1) / 0.55), transparent 75%)",
        }}
      />
      <div className="relative flex h-full items-center gap-1 pr-1 pl-2">
        <motion.div
          className="relative flex h-full min-w-0 flex-1"
          style={{ x, y, touchAction: "none" }}
          drag
          dragDirectionLock
          dragMomentum={false}
          onDragStart={() => (dragged.current = true)}
          onDragEnd={onDragEnd}
        >
          {/* The open button fills the row behind the artwork and text; title and artist are plain text so any tap opens Now Playing (links live there). */}
          <div className="relative flex h-full min-w-0 flex-1 items-center gap-3">
            <Pressable
              aria-label={`Open Now Playing: ${track.title}`}
              pressScale={1}
              onClick={() => {
                if (!dragged.current) open();
              }}
              className="absolute inset-0 rounded-sm"
            />
            <Artwork
              src={track.artworkUrl}
              shape="sm"
              size={40}
              priority
              className="pointer-events-none"
            />
            <span className="pointer-events-none relative flex min-w-0 flex-1 flex-col items-start text-left">
              <span className="block max-w-full truncate text-body font-semibold text-fg">
                {track.title}
              </span>
              {passive || tapToPlay ? (
                <ConnectStatus interactive={false} className="max-w-full" />
              ) : (
                <span className="block max-w-full truncate text-caption text-fg-2">
                  {track.artist}
                </span>
              )}
            </span>
          </div>
        </motion.div>
        <PlayPauseButton size="sm" />
        <Pressable
          aria-label="Next"
          pressScale={0.88}
          onClick={() => transport.next()}
          className="inline-flex size-11 items-center justify-center text-fg"
        >
          <Icon name="next" size={22} />
        </Pressable>
      </div>
      <ProgressLine />
    </motion.div>
  );
}
