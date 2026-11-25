import { useState } from 'react';
import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { fade, fadeFast, springs, useIsReducedMotion } from '../design/motion';
import { LyricsView } from '../features/lyrics';
import { IconButton } from '../ui/IconButton';
import { cn } from '../ui/cn';
import { NowPlayingPanel, NowPlayingWash } from '../player/NowPlayingPanel';
import { Queue } from '../player/Queue';
import { ContextLink } from '../player/TrackLinks';
import { ResizeHandle } from './ResizeHandle';
import { panelVisible, useUiStore } from './uiStore';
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
  const kind = useUiStore((s) => (panelVisible(s) ? s.rightPanel : null));
  const reduce = useIsReducedMotion();
  // Now Playing is the home view: queue/lyrics push in from the right, back slides them out.
  const depth = kind === 'now' ? 0 : 1;
  const [prevDepth, setPrevDepth] = useState(depth);
  const [dir, setDir] = useState(0);
  if (depth !== prevDepth) {
    setPrevDepth(depth);
    setDir(depth > prevDepth ? 1 : -1);
  }
  const shift = reduce ? 0 : 28;

  return (
    <AnimatePresence>
      {kind && (
        <motion.aside
          key="right-panel"
          data-vt="right-panel"
          aria-label={TITLES[kind]}
          className="fixed top-0 right-0 bottom-[var(--player-bar-h)] z-panel w-[var(--right-panel-w)] border-l border-line bg-elevated"
          initial={{ opacity: 0, x: reduce ? 0 : 40 }}
          animate={{ opacity: 1, x: 0, transition: reduce ? fadeFast : springs.sheet }}
          exit={{ opacity: 0, x: reduce ? 0 : 40, transition: fadeFast }}
        >
          <ResizeHandle target="panel" label="Resize panel" edge="left" />
          <div className="relative h-full overflow-hidden">
            {/* Views overlap briefly: the old one leaves fast, the new one slides in on its own background. */}
            <AnimatePresence initial={false} custom={dir}>
              <motion.div
                key={kind}
                custom={dir}
                className="absolute inset-0 flex flex-col bg-elevated"
                variants={{
                  enter: (d: number) => ({ opacity: 0, x: d * shift }),
                  center: { opacity: 1, x: 0, transition: reduce ? fade : springs.smooth },
                  exit: (d: number) => ({ opacity: 0, x: -d * shift * 0.6, transition: fadeFast }),
                }}
                initial="enter"
                animate="center"
                exit="exit"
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
  // Idle, Now Playing is not shown, so there is nothing to go back to.
  const hasTrack = useUiStore((s) => s.hasTrack);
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
      <header className={cn('flex shrink-0 items-center gap-1 py-2 pr-2', hasTrack ? 'pl-1' : 'pl-4')}>
        {hasTrack && <IconButton icon="chevron-left" label="Back to Now Playing" onClick={back} />}
        <h2 className="min-w-0 flex-1 truncate text-sub font-bold text-fg">{TITLES[kind]}</h2>
        <IconButton icon="close" label="Close panel" onClick={close} />
      </header>
      <div className="min-h-0 flex-1 overflow-hidden">{content ?? (kind === 'queue' ? <Queue narrow /> : <LyricsView compact />)}</div>
    </>
  );
}
