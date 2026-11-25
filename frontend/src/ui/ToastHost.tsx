import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { fadeFast, springs, useIsReducedMotion } from '../design/motion';
import { Pressable } from './Pressable';
import { useToastStore } from './toast';
import type { ToastItem } from './toast';

function ToastView({ item }: { item: ToastItem }) {
  const dismiss = useToastStore((s) => s.dismiss);
  const reduce = useIsReducedMotion();

  useEffect(() => {
    const id = window.setTimeout(() => dismiss(item.id), item.duration);
    return () => window.clearTimeout(id);
  }, [dismiss, item.id, item.duration, item.version]);

  return (
    <motion.div
      layout={!reduce}
      role="status"
      initial={{ opacity: 0, y: reduce ? 0 : 16, scale: reduce ? 1 : 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1, transition: reduce ? fadeFast : springs.bouncy }}
      exit={{ opacity: 0, transition: fadeFast }}
      className="glass-float pointer-events-auto flex min-h-12 w-full max-w-md items-center gap-3 rounded-lg border py-1.5 pr-1.5 pl-4"
    >
      {/* Tapping the message dismisses it, so a toast never blocks what's underneath for long. */}
      <p className="min-w-0 flex-1 cursor-default text-body font-medium text-fg" onClick={() => dismiss(item.id)}>
        {item.message}
      </p>
      {item.action && (
        <Pressable
          className="min-h-11 shrink-0 rounded-full px-4 text-body font-semibold text-accent hover:bg-white/8"
          onClick={() => {
            item.action?.onClick();
            dismiss(item.id);
          }}
        >
          {item.action.label}
        </Pressable>
      )}
    </motion.div>
  );
}

/**
 * Mount once. Sits above the bottom chrome via the shell's --chrome-bottom variable (set on <html>).
 * Portaled to <body>: the shell is a fixed box (its own stacking context), so from inside it the
 * toasts could not rise above overlays portaled to <body> (Now Playing, sheets, menus).
 */
export function ToastHost() {
  const toasts = useToastStore((s) => s.toasts);
  return createPortal(
    <div
      className="pointer-events-none fixed inset-x-0 z-toast flex flex-col items-center gap-2 px-4"
      style={{ bottom: 'calc(var(--chrome-bottom, var(--safe-bottom)) + 12px)' }}
      aria-live="polite"
      data-vt="toasts"
      // Stays usable over a modal (Undo), which inerts the rest of <body>.
      data-modal-exempt=""
    >
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <ToastView key={t.id} item={t} />
        ))}
      </AnimatePresence>
    </div>,
    document.body,
  );
}
