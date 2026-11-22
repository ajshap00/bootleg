import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { useIsReducedMotion } from '../../design/motion';

/** Indeterminate bar (transform-only) with an elapsed-time readout, since the server reports no progress. */
export function ProgressBar({ label }: { label: string }) {
  const reduce = useIsReducedMotion();
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setSecs((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, []);
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-2">
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
        {reduce ? (
          <div className="h-full w-full animate-pulse rounded-full bg-accent/60 motion-reduce:animate-none" />
        ) : (
          <motion.div
            className="h-full w-1/3 rounded-full bg-accent"
            initial={{ x: '-100%' }}
            animate={{ x: '300%' }}
            transition={{ duration: 1.3, ease: 'easeInOut', repeat: Infinity }}
          />
        )}
      </div>
      <p className="text-caption text-fg-2">
        {label} <span className="tabular text-fg-3">{secs}s</span>
      </p>
    </div>
  );
}
