import { useEffect, useRef } from "react";
import { animate, motion, useMotionValue } from "motion/react";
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
/** A vertical move locks to the lift past this many px. */
const LIFT_SLOP = 8;

/** Mobile mini player: sits above the tab bar. Tap or swipe up opens Now Playing; swipe left/right skips. */
export function MiniPlayer() {
  const track = useDisplayTrack();
  const passive = usePassive();
  const tapToPlay = useConnect((c) => c.tapToPlay);
  const reduce = useIsReducedMotion();
  const { slots, scroller } = useSkipCarousel(reduce);
  const y = useMotionValue(0);
  // A lift ends with a click on the open button underneath; this swallows that click.
  const dragged = useRef(false);
  const lift = useRef<{ id: number; x: number; y: number; locked: boolean } | null>(null);
  if (!track) return null;

  const open = () => useNowPlayingUi.getState().setOpen(true);
  // The strip pans sideways natively (touch-action: pan-x, so the browser owns that and sends
  // pointercancel); a vertical move arrives here as pointer events and lifts the row.
  const onPointerDown = (e: React.PointerEvent) => {
    lift.current = { id: e.pointerId, x: e.clientX, y: e.clientY, locked: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const l = lift.current;
    if (!l || l.id !== e.pointerId) return;
    if (!l.locked) {
      const dy = Math.abs(e.clientY - l.y);
      if (dy < LIFT_SLOP || dy < Math.abs(e.clientX - l.x)) return;
      // Measured from the lock, so the row does not jump by the slop.
      l.locked = true;
      l.y = e.clientY;
      dragged.current = true;
      y.stop();
    }
    const off = e.clientY - l.y;
    y.set(off < 0 ? off : off * 0.25);
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    const l = lift.current;
    if (!l || l.id !== e.pointerId) return;
    lift.current = null;
    if (!l.locked) return;
    window.setTimeout(() => (dragged.current = false), 0);
    const off = y.get();
    const velocity = y.getVelocity();
    animate(y, 0, reduce ? fadeFast : { ...springs.settle, velocity });
    if (e.type === "pointerup" && (off < -OPEN_OFFSET || velocity < -OPEN_VELOCITY)) open();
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
            ref={scroller}
            className="no-scrollbar h-full snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain"
            style={{ y, touchAction: "pan-x" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
          >
            <div className="relative flex h-full gap-4">
              {slots.map((s) => (
                <div
                  key={s.key}
                  aria-hidden={s.pos !== 0 || undefined}
                  className="h-full w-full shrink-0 snap-start snap-always"
                >
                  <div className="relative flex h-full items-center gap-3">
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
                </div>
              ))}
            </div>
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
