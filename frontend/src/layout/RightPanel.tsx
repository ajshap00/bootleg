import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { fadeFast, springs, useIsReducedMotion } from '../design/motion';
import { cn } from '../ui/cn';
import { Pressable } from '../ui/Pressable';
import { LyricsView } from '../features/lyrics';
import { IconButton } from '../ui/IconButton';
import { Queue } from '../player/Queue';
import { useUiStore } from './uiStore';
import type { RightPanelKind } from './uiStore';

const TITLES: Record<RightPanelKind, string> = { queue: 'Queue', lyrics: 'Lyrics' };
const KINDS: RightPanelKind[] = ['queue', 'lyrics'];

export interface RightPanelProps {
  /** Panel bodies supplied by later phases. Missing ones show an empty state. */
  content?: Partial<Record<RightPanelKind, ReactNode>>;
}

/** Desktop-only slide-in panel to the right of the main content. */
export function RightPanel({ content }: RightPanelProps) {
  const kind = useUiStore((s) => s.rightPanel);
  const close = useUiStore((s) => s.closeRightPanel);
  const open = (k: RightPanelKind) => useUiStore.setState({ rightPanel: k });
  const reduce = useIsReducedMotion();

  return (
    <AnimatePresence>
      {kind && (
        <motion.aside
          key="right-panel"
          aria-label={TITLES[kind]}
          className="fixed top-0 right-0 bottom-[var(--player-bar-h)] z-panel flex w-[var(--right-panel-w)] flex-col border-l border-line bg-elevated"
          initial={{ opacity: 0, x: reduce ? 0 : 40 }}
          animate={{ opacity: 1, x: 0, transition: reduce ? fadeFast : springs.sheet }}
          exit={{ opacity: 0, x: reduce ? 0 : 40, transition: fadeFast }}
        >
          <header className="flex items-center justify-between gap-2 py-2 pr-2 pl-3">
            <div role="tablist" aria-label="Panel" className="flex gap-1">
              {KINDS.map((k) => (
                <Pressable
                  key={k}
                  role="tab"
                  aria-selected={k === kind}
                  pressScale={0.95}
                  onClick={() => open(k)}
                  className={cn(
                    'relative min-h-11 rounded-full px-3 text-sub font-bold transition-colors duration-150',
                    k === kind ? 'text-fg' : 'text-fg-3 hover:text-fg-2',
                  )}
                >
                  {k === kind && (
                    <motion.span
                      layoutId="right-panel-tab"
                      className="absolute inset-0 rounded-full bg-surface-high"
                      transition={reduce ? fadeFast : springs.snappy}
                    />
                  )}
                  <span className="relative">{TITLES[k]}</span>
                </Pressable>
              ))}
            </div>
            <IconButton icon="close" label="Close panel" onClick={close} />
          </header>
          <div role="tabpanel" className="min-h-0 flex-1 overflow-hidden">
            {content?.[kind] ?? (kind === 'queue' ? <Queue /> : <LyricsView compact />)}
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
