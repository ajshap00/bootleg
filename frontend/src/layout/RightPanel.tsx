import { useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { fadeFast, springs, useIsReducedMotion } from '../design/motion';
import { cn } from '../ui/cn';
import { Pressable } from '../ui/Pressable';
import { LyricsView } from '../features/lyrics';
import { IconButton } from '../ui/IconButton';
import { Queue } from '../player/Queue';
import { ResizeHandle } from './ResizeHandle';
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
  const tabsRef = useRef<HTMLDivElement>(null);

  // Roving tabindex: arrows/Home/End move focus and selection together.
  const onTabKey = (e: KeyboardEvent) => {
    const i = kind ? KINDS.indexOf(kind) : 0;
    let next: number;
    if (e.key === 'ArrowRight') next = (i + 1) % KINDS.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + KINDS.length) % KINDS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = KINDS.length - 1;
    else return;
    e.preventDefault();
    open(KINDS[next] as RightPanelKind);
    tabsRef.current?.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus();
  };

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
          <ResizeHandle target="panel" label="Resize panel" edge="left" />
          <header className="flex items-center justify-between gap-2 py-2 pr-2 pl-3">
            <div ref={tabsRef} role="tablist" aria-label="Panel" className="flex gap-1" onKeyDown={onTabKey}>
              {KINDS.map((k) => (
                <Pressable
                  key={k}
                  role="tab"
                  id={`right-panel-tab-${k}`}
                  aria-selected={k === kind}
                  aria-controls="right-panel-body"
                  tabIndex={k === kind ? 0 : -1}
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
          <div role="tabpanel" id="right-panel-body" aria-labelledby={`right-panel-tab-${kind}`} className="min-h-0 flex-1 overflow-hidden">
            {content?.[kind] ?? (kind === 'queue' ? <Queue /> : <LyricsView compact />)}
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
