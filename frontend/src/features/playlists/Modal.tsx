import { useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { fadeFast, springs, useIsReducedMotion } from '../../design/motion';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { Sheet } from '../../ui/Sheet';
import { useModalLayer } from '../../ui/useModalLayer';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}

/** Bottom sheet below 1024px, centered dialog above. */
export function Modal({ open, onClose, title, children }: ModalProps) {
  const desktop = useIsDesktop();
  if (!desktop) {
    return (
      <Sheet open={open} onClose={onClose} title={title}>
        {children}
      </Sheet>
    );
  }
  return createPortal(
    <AnimatePresence>
      {open && (
        <Dialog onClose={onClose} title={title}>
          {children}
        </Dialog>
      )}
    </AnimatePresence>,
    document.body,
  );
}

function Dialog({ onClose, title, children }: Omit<ModalProps, 'open'>) {
  const reduce = useIsReducedMotion();
  const panel = useRef<HTMLDivElement>(null);
  // Presence, not mount: the dialog stays mounted through its exit animation.
  useModalLayer(panel, useIsPresent(), onClose);

  return (
    <div className="fixed inset-0 z-sheet flex items-center justify-center p-6" role="presentation">
      <motion.div
        className="absolute inset-0 bg-black/60"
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
        className="relative flex max-h-[80dvh] w-full max-w-md flex-col rounded-xl border border-line bg-elevated shadow-[0_24px_80px_rgb(0_0_0/0.6)]"
        initial={{ opacity: 0, scale: reduce ? 1 : 0.95 }}
        animate={{ opacity: 1, scale: 1, transition: reduce ? fadeFast : springs.snappy }}
        exit={{ opacity: 0, scale: reduce ? 1 : 0.97, transition: fadeFast }}
      >
        <h2 className="px-5 pt-5 pb-3 text-sub font-bold text-fg">{title}</h2>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">{children}</div>
      </motion.div>
    </div>
  );
}
