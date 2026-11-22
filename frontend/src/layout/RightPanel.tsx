import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { fadeFast, springs, useIsReducedMotion } from '../design/motion';
import { EmptyState } from '../ui/EmptyState';
import { IconButton } from '../ui/IconButton';
import { useUiStore } from './uiStore';
import type { RightPanelKind } from './uiStore';

const TITLES: Record<RightPanelKind, string> = { queue: 'Queue', lyrics: 'Lyrics' };

export interface RightPanelProps {
  /** Panel bodies supplied by later phases. Missing ones show an empty state. */
  content?: Partial<Record<RightPanelKind, ReactNode>>;
}

/** Desktop-only slide-in panel to the right of the main content. */
export function RightPanel({ content }: RightPanelProps) {
  const kind = useUiStore((s) => s.rightPanel);
  const close = useUiStore((s) => s.closeRightPanel);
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
          <header className="flex items-center justify-between py-2 pr-2 pl-5">
            <h2 className="text-sub font-bold text-fg">{TITLES[kind]}</h2>
            <IconButton icon="close" label="Close panel" onClick={close} />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {content?.[kind] ?? (
              <EmptyState
                icon={kind === 'queue' ? 'queue' : 'lyrics'}
                title={kind === 'queue' ? 'Nothing queued' : 'No lyrics yet'}
                description={kind === 'queue' ? 'Play something and it shows up here.' : 'Lyrics appear while a track plays.'}
              />
            )}
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
