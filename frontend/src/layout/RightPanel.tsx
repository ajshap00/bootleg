import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { fade, fadeFast, springs, useIsReducedMotion } from '../design/motion';
import { LyricsView } from '../features/lyrics';
import { IconButton } from '../ui/IconButton';
import { NowPlayingPanel, NowPlayingWash } from '../player/NowPlayingPanel';
import { Queue } from '../player/Queue';
import { ContextLink } from '../player/TrackLinks';
import { ResizeHandle } from './ResizeHandle';
import { useUiStore } from './uiStore';
import type { RightPanelKind } from './uiStore';

const TITLES: Record<RightPanelKind, string> = { now: 'Now Playing', queue: 'Queue', lyrics: 'Lyrics' };

export interface RightPanelProps {
  /** Optional replacement bodies per view. */
  content?: Partial<Record<RightPanelKind, ReactNode>>;
}

/**
 * Desktop-only slide-in panel to the right of the main content. Now Playing is its home view;
 * the player bar's Queue and Lyrics toggles take it over, with a back arrow to Now Playing.
 */
export function RightPanel({ content }: RightPanelProps) {
  const kind = useUiStore((s) => s.rightPanel);
  const reduce = useIsReducedMotion();

  return (
    <AnimatePresence>
      {kind && (
        <motion.aside
          key="right-panel"
          aria-label={TITLES[kind]}
          className="fixed top-0 right-0 bottom-[var(--player-bar-h)] z-panel w-[var(--right-panel-w)] border-l border-line bg-elevated"
          initial={{ opacity: 0, x: reduce ? 0 : 40 }}
          animate={{ opacity: 1, x: 0, transition: reduce ? fadeFast : springs.sheet }}
          exit={{ opacity: 0, x: reduce ? 0 : 40, transition: fadeFast }}
        >
          <ResizeHandle target="panel" label="Resize panel" edge="left" />
          <div className="relative h-full overflow-hidden">
            {/* Views overlap while they crossfade; only opacity animates. */}
            <AnimatePresence initial={false}>
              <motion.div
                key={kind}
                className="absolute inset-0 flex flex-col"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: reduce ? fadeFast : fade }}
                exit={{ opacity: 0, transition: fadeFast }}
              >
                <PanelView kind={kind} content={content?.[kind]} />
              </motion.div>
            </AnimatePresence>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

function PanelView({ kind, content }: { kind: RightPanelKind; content?: ReactNode }) {
  const close = useUiStore((s) => s.closeRightPanel);
  const back = () => useUiStore.getState().openRightPanel('now');

  if (kind === 'now') {
    return (
      <>
        <NowPlayingWash />
        <header className="relative flex shrink-0 items-center gap-2 py-2 pr-2 pl-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-micro font-semibold tracking-wide text-fg-2 uppercase">Playing from</h2>
            <ContextLink fallback="Your queue" className="text-sub font-bold text-fg" />
          </div>
          <IconButton icon="close" label="Close panel" onClick={close} />
        </header>
        <div className="relative min-h-0 flex-1">{content ?? <NowPlayingPanel />}</div>
      </>
    );
  }

  return (
    <>
      <header className="flex shrink-0 items-center gap-1 py-2 pr-2 pl-1">
        <IconButton icon="chevron-left" label="Back to Now Playing" onClick={back} />
        <h2 className="min-w-0 flex-1 truncate text-sub font-bold text-fg">{TITLES[kind]}</h2>
        <IconButton icon="close" label="Close panel" onClick={close} />
      </header>
      <div className="min-h-0 flex-1 overflow-hidden">{content ?? (kind === 'queue' ? <Queue /> : <LyricsView compact />)}</div>
    </>
  );
}
