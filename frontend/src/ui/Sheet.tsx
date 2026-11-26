import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useDragControls, useIsPresent, useMotionValue } from 'motion/react';
import type { PanInfo } from 'motion/react';
import { SETTLE_OMEGA, fade, fadeFast, springs, useIsReducedMotion } from '../design/motion';
import { springFrames } from '../design/springFrames';
import { cn } from './cn';
import { useModalLayer } from './useModalLayer';
import { useSheetSlide, useTouchDismiss } from './useSheetSlide';
import { useBackToClose } from './useBackToClose';

const DISMISS_OFFSET = 110;
const DISMISS_VELOCITY = 600;

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  className?: string;
  /**
   * The body owns its scrolling (a list with its own scroller): the sheet's content area stops
   * scrolling and padding, and only clears the home indicator. Give the panel a height via className.
   */
  ownScroll?: boolean;
  /** See-through variant: a lighter glass and a lighter dim, so the page behind shows more. */
  clear?: boolean;
}

/** `clear` panel fill: the float glass at about half its opacity. */
const CLEAR_BG = 'linear-gradient(var(--glass-tint), var(--glass-tint)), rgb(26 26 32 / 0.42)';

/**
 * Bottom sheet. Drag the handle or header down to dismiss, or the content once it is scrolled to
 * its top: follows the finger 1:1 and settles back or slides off on distance or flick velocity.
 */
export function Sheet(props: SheetProps) {
  useBackToClose(props.open, props.onClose);
  return createPortal(<AnimatePresence>{props.open && <SheetPanel {...props} />}</AnimatePresence>, document.body);
}

function SheetPanel({ onClose, title, children, className, ownScroll, clear }: SheetProps) {
  const controls = useDragControls();
  const reduce = useIsReducedMotion();
  // The finger drives this value; the entrance and releases run as compositor animations (WAAPI)
  // on the panel, so the menu's first render or a busy main thread cannot stall them.
  const y = useMotionValue(0);
  const panel = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const fadeOut = useRef<Animation | null>(null);
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  // Focus moves in and is trapped, the page goes inert, Escape closes, focus returns to the opener.
  // No body scroll lock needed: inside the shell the document never scrolls (pageScroll.ts),
  // and the backdrop covers the page scroller.
  useModalLayer(panel, useIsPresent(), onClose);

  const sheet = useSheetSlide(panel, y, {
    reduce,
    dismissOffset: DISMISS_OFFSET,
    dismissVelocity: DISMISS_VELOCITY,
    onDismissed: onClose,
    onDismissStart: (duration) => {
      fadeOut.current = backdrop.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration, fill: 'forwards' }) ?? null;
    },
  });
  const grab = () => {
    fadeOut.current?.cancel();
    fadeOut.current = null;
    sheet.grab();
  };
  useTouchDismiss(reduce ? null : content, null, y, grab, sheet.release);

  useLayoutEffect(() => {
    const el = panel.current;
    if (reduce || !el) return;
    const { frames, duration } = springFrames(el.offsetHeight, 0, 0, { omega: SETTLE_OMEGA });
    sheet.play(el.animate(frames.map((v) => ({ transform: `translateY(${v}px)` })), { duration, easing: 'linear' }));
    // Mount only: a later reduced-motion flip must not replay the entrance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onDragEnd = (_: PointerEvent, info: PanInfo) => sheet.release(info.offset.y, info.velocity.y);

  return (
    <div className="fixed inset-0 z-sheet flex items-end justify-center" role="presentation">
      <motion.div
        ref={backdrop}
        className={cn('absolute inset-0', clear ? 'bg-black/25' : 'bg-black/50')}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={fadeFast}
        onClick={onClose}
      />
      <motion.div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          'glass-float relative flex max-h-[90dvh] w-full max-w-lg flex-col rounded-t-xl border border-b-0',
          className,
        )}
        initial={reduce ? { opacity: 0 } : false}
        animate={reduce ? { opacity: 1, transition: fade } : undefined}
        exit={reduce ? { opacity: 0, transition: fade } : { y: '100%', transition: springs.sheet }}
        // Its own compositing layer: drag and slides move it without repainting what is under it.
        style={{ y, willChange: 'transform', ...(clear && { background: CLEAR_BG }) }}
        drag={reduce ? false : 'y'}
        dragControls={controls}
        dragListener={false}
        dragConstraints={{ top: 0 }}
        dragElastic={{ top: 0.04, bottom: 1 }}
        dragMomentum={false}
        onDragStart={sheet.hold}
        onDragEnd={onDragEnd}
      >
        <div
          className="flex shrink-0 cursor-grab touch-none flex-col items-center pt-2.5 active:cursor-grabbing"
          onPointerDown={(e) => {
            fadeOut.current?.cancel();
            fadeOut.current = null;
            sheet.press();
            controls.start(e);
          }}
        >
          <div className="h-1 w-9 rounded-full bg-white/25" />
          {title && <h2 className="px-5 pt-3 pb-2 text-sub font-bold text-fg">{title}</h2>}
          {!title && <div className="h-3" />}
        </div>
        <div
          ref={setContent}
          className={
            ownScroll
              ? 'min-h-0 flex-1 overflow-hidden pb-[var(--safe-bottom)]'
              : 'min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(16px,var(--safe-bottom))]'
          }
        >
          {children}
        </div>
      </motion.div>
    </div>
  );
}
