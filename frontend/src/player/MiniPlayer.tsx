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
import { useSkipCarousel } from "./skipCarousel";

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

// An upward swipe opens Now Playing past this distance (px) or speed (px/s).
const OPEN_OFFSET = 30;
const OPEN_VELOCITY = 450;
/** Gap between the carousel's rows, px. */
const ROW_GAP = 16;

/** Mobile mini player: sits above the tab bar. Tap or swipe up opens Now Playing; swipe left/right skips. */
export function MiniPlayer() {
  const track = useDisplayTrack();
  const passive = usePassive();
  const tapToPlay = useConnect((c) => c.tapToPlay);
  const reduce = useIsReducedMotion();
  const strip = useRef<HTMLDivElement>(null);
  const carousel = useSkipCarousel(reduce, () => (strip.current?.offsetWidth ?? 0) + ROW_GAP);
  const y = useMotionValue(0);
  // A pan ends with a click on the open button underneath; this swallows that click.
  const dragged = useRef(false);
  // Axis the current pan locked to on its first move.
  const axis = useRef<'x' | 'y' | null>(null);
  if (!track) return null;

  const open = () => useNowPlayingUi.getState().setOpen(true);
  // Pan, not drag: the handlers place the strip themselves (1:1, with resistance where there is
  // nothing to skip to) and nothing renders per frame.
  const onPanStart = (_: PointerEvent, info: PanInfo) => {
    dragged.current = true;
    const sideways = Math.abs(info.offset.x) > Math.abs(info.offset.y);
    axis.current = sideways ? (carousel.grab() ? 'x' : null) : 'y';
    if (axis.current === 'y') y.stop();
  };
  const onPan = (_: PointerEvent, info: PanInfo) => {
    if (axis.current === 'x') carousel.drag(info.offset.x);
    else if (axis.current === 'y') y.set(info.offset.y < 0 ? info.offset.y : info.offset.y * 0.25);
  };
  const onPanEnd = (_: PointerEvent, info: PanInfo) => {
    window.setTimeout(() => (dragged.current = false), 0);
    if (axis.current === 'x') carousel.release(info.velocity.x);
    else if (axis.current === 'y') {
      animate(y, 0, reduce ? fadeFast : { ...springs.snappy, velocity: info.velocity.y });
      if (info.offset.y < -OPEN_OFFSET || info.velocity.y < -OPEN_VELOCITY) open();
    }
    axis.current = null;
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
        {/* Clips the carousel's neighbour rows at the buttons. */}
        <div className="relative h-full min-w-0 flex-1 overflow-hidden">
          <motion.div
            ref={strip}
            className="relative h-full will-change-transform"
            style={{ x: carousel.x, y, touchAction: "none" }}
            onPanStart={onPanStart}
            onPan={onPan}
            onPanEnd={onPanEnd}
          >
            {carousel.slots.map((s) => (
              <div
                key={s.key}
                aria-hidden={s.pos !== 0 || undefined}
                className="absolute inset-0 flex items-center gap-3"
                style={s.pos === 0 ? undefined : { translate: `calc(${s.pos} * (100% + ${ROW_GAP}px)) 0` }}
              >
                {/* The open button fills the row behind the artwork and text; title and artist are plain text so any tap opens Now Playing (links live there). */}
                {s.pos === 0 && (
                  <Pressable
                    aria-label={`Open Now Playing: ${s.track.title}`}
                    pressScale={1}
                    onClick={() => {
                      if (!dragged.current) open();
                    }}
                    className="absolute inset-0 rounded-sm"
                  />
                )}
                <Artwork
                  src={s.track.artworkUrl}
                  shape="sm"
                  size={40}
                  priority
                  className="pointer-events-none"
                />
                <span className="pointer-events-none relative flex min-w-0 flex-1 flex-col items-start text-left">
                  <span className="block max-w-full truncate text-body font-semibold text-fg">
                    {s.track.title}
                  </span>
                  {s.pos === 0 && (passive || tapToPlay) ? (
                    <ConnectStatus interactive={false} className="max-w-full" />
                  ) : (
                    <span className="block max-w-full truncate text-caption text-fg-2">
                      {s.track.artist}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </motion.div>
        </div>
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
