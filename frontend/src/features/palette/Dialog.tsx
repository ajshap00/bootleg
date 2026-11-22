import { useEffect, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { fadeFast, springs, useIsReducedMotion } from '../../design/motion';
import { cn } from '../../ui/cn';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
  className?: string;
}

/** Centered modal with a spring open. Escape closes and is swallowed before other global handlers see it. */
export function Dialog({ open, onClose, label, children, className }: DialogProps) {
  const reduce = useIsReducedMotion();
  const restore = useRef<Element | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restore.current = document.activeElement;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    // Move focus into the panel unless a child (e.g. the palette input) already took it.
    const raf = requestAnimationFrame(() => {
      const el = panel.current;
      if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey, true);
      if (restore.current instanceof HTMLElement) restore.current.focus({ preventScroll: true });
    };
  }, [open, onClose]);

  const onPanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Keep global player shortcuts from seeing keys while the dialog is open.
    if (e.key !== 'Escape') e.stopPropagation();
    if (e.key !== 'Tab') return;
    const el = panel.current;
    if (!el) return;
    const items = Array.from(
      el.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'),
    );
    if (items.length === 0) {
      e.preventDefault();
      el.focus();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === el)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    } else if (!el.contains(active)) {
      e.preventDefault();
      first.focus();
    }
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
