import { useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { fadeFast, springs, useIsReducedMotion } from '../../design/motion';
import { cn } from '../../ui/cn';
import { useModalLayer } from '../../ui/useModalLayer';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
  className?: string;
}

/** Centered modal with a spring open. Escape closes it; global shortcuts skip a handled (defaultPrevented) Escape. */
export function Dialog({ open, onClose, label, children, className }: DialogProps) {
  const reduce = useIsReducedMotion();
  const panel = useRef<HTMLDivElement | null>(null);
  // Focus in (unless a child such as the palette input took it), Tab trap, Escape, focus back on close.
  useModalLayer(panel, open, onClose);

  // Keep global player shortcuts from seeing keys while the dialog is open.
  const onPanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape') e.stopPropagation();
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-menu flex items-start justify-center px-4 pt-[max(1rem,env(safe-area-inset-top))] sm:pt-[12vh]">
          <motion.div
            aria-hidden="true"
            className="absolute inset-0 bg-black/60"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: fadeFast }}
            exit={{ opacity: 0, transition: fadeFast }}
            onClick={onClose}
          />
          <motion.div
            ref={panel}
            tabIndex={-1}
            onKeyDown={onPanelKeyDown}
            role="dialog"
            aria-modal="true"
            aria-label={label}
            className={cn(
              'relative flex max-h-[min(70dvh,560px)] w-full max-w-[640px] flex-col overflow-hidden rounded-xl outline-none border border-line-strong bg-elevated shadow-[0_24px_80px_rgb(0_0_0/0.6)]',
              className,
            )}
            initial={{ opacity: 0, scale: reduce ? 1 : 0.96, y: reduce ? 0 : -8 }}
            animate={{ opacity: 1, scale: 1, y: 0, transition: reduce ? fadeFast : springs.sheet }}
            exit={{ opacity: 0, scale: reduce ? 1 : 0.98, transition: fadeFast }}
          >
            {children}
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
