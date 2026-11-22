import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useDragControls } from 'motion/react';
import type { PanInfo } from 'motion/react';
import { fadeFast, sheetVariants, useIsReducedMotion } from '../design/motion';
import { cn } from './cn';

const DISMISS_OFFSET = 110;
const DISMISS_VELOCITY = 600;

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  className?: string;
}

/**
 * Bottom sheet. Drag the handle or header down to dismiss: follows the finger
 * with rubber-band resistance and snaps closed on distance or flick velocity.
 */
export function Sheet({ open, onClose, title, children, className }: SheetProps) {
  const controls = useDragControls();
  const reduce = useIsReducedMotion();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    // position:fixed lock: the only way to stop the page scrolling behind a sheet on iOS Safari.
    const { body } = document;
    const y = window.scrollY;
    const prev = { overflow: body.style.overflow, position: body.style.position, top: body.style.top, width: body.style.width };
    body.style.overflow = 'hidden';
    body.style.position = 'fixed';
    body.style.top = `-${y}px`;
    body.style.width = '100%';
    return () => {
      window.removeEventListener('keydown', onKey);
      Object.assign(body.style, prev);
      window.scrollTo(0, y);
    };
  }, [open, onClose]);

  const onDragEnd = (_: PointerEvent, info: PanInfo) => {
    if (info.offset.y > DISMISS_OFFSET || info.velocity.y > DISMISS_VELOCITY) onClose();
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-sheet flex items-end justify-center" role="presentation">
          <motion.div
            className="absolute inset-0 bg-black/60"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={fadeFast}
            onClick={onClose}
          />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className={cn(
              'relative flex max-h-[90dvh] w-full max-w-lg flex-col rounded-t-xl border border-b-0 border-line bg-elevated shadow-[0_-12px_48px_rgb(0_0_0/0.5)]',
              className,
            )}
            variants={sheetVariants(reduce)}
            initial="hidden"
            animate="visible"
            exit="hidden"
            drag={reduce ? false : 'y'}
            dragControls={controls}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.04, bottom: 0.55 }}
            onDragEnd={onDragEnd}
          >
            <div
              className="flex shrink-0 cursor-grab touch-none flex-col items-center pt-2.5 active:cursor-grabbing"
              onPointerDown={(e) => controls.start(e)}
            >
              <div className="h-1 w-9 rounded-full bg-white/25" />
              {title && <h2 className="px-5 pt-3 pb-2 text-sub font-bold text-fg">{title}</h2>}
              {!title && <div className="h-3" />}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(16px,var(--safe-bottom))]">
              {children}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
