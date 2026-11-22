import { useRef } from 'react';
import { Reorder, useDragControls } from 'motion/react';
import { Link } from 'react-router';
import { Artwork } from '../ui/Artwork';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icons';
import { Pressable } from '../ui/Pressable';
import { SwipeRow } from '../ui/SwipeRow';
import { VirtualList } from '../ui/VirtualList';
import { cn } from '../ui/cn';
import { formatTime } from './format';
import { PlayingIndicator } from './PlayingIndicator';
import { usePlayerStore } from './store';
import type { QueueItem } from './store';

/** Above this many upcoming tracks the context list is virtualized and loses drag-reorder. */
const REORDER_LIMIT = 60;
const ROW_H = 60;

interface RowProps {
  item: QueueItem;
  bg: string;
  current?: boolean;
  /** Pointer-down handler for the drag handle; omit to hide the handle. */
  onHandleDown?: (e: React.PointerEvent) => void;
  removable?: boolean;
}

function QueueRow({ item, bg, current, onHandleDown, removable = true }: RowProps) {
  const playing = usePlayerStore((s) => s.playing);
  const { track } = item;
  const body = (
    <div className={cn('flex h-[60px] items-center gap-1 rounded-sm pr-1 pl-2', bg)}>
      <Pressable
        pressScale={0.99}
        onClick={() => usePlayerStore.getState().playItem(item.uid)}
        disabled={current}
        className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-100"
      >
        <Artwork src={track.artworkUrl} shape="sm" size={44} />
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-body font-semibold', current ? 'text-accent' : 'text-fg')}>
            {track.title}
          </span>
          <span className="block truncate text-caption text-fg-2">{track.artist}</span>
        </span>
        {current ? (
          <PlayingIndicator playing={playing} />
        ) : (
          <span className="tabular text-caption text-fg-3">{formatTime(track.duration)}</span>
        )}
      </Pressable>
      {onHandleDown && (
        <div
          aria-label="Drag to reorder"
          role="button"
          tabIndex={-1}
          onPointerDown={onHandleDown}
          className="flex size-11 shrink-0 cursor-grab items-center justify-center text-fg-3 active:cursor-grabbing"
          style={{ touchAction: 'none' }}
        >
          <Icon name="drag-handle" size={20} />
        </div>
      )}
    </div>
  );
  if (!removable || current) return body;
  return (
    <SwipeRow
      actionLabel="Remove"
      actionIcon="close"
      tone="danger"
      className={bg}
      onCommit={() => usePlayerStore.getState().removeFromQueue(item.uid)}
    >
      {body}
    </SwipeRow>
  );
}

function ReorderRow({ item, bg }: { item: QueueItem; bg: string }) {
  const controls = useDragControls();
  return (
    <Reorder.Item
      as="div"
      value={item}
      dragListener={false}
      dragControls={controls}
      whileDrag={{ scale: 1.02, boxShadow: '0 12px 32px rgb(0 0 0 / 0.5)', zIndex: 2 }}
      className="relative rounded-sm"
    >
      <QueueRow item={item} bg={bg} onHandleDown={(e) => controls.start(e)} />
    </Reorder.Item>
  );
}

function SectionHeader({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between px-3 pt-5 pb-1">
      <h3 className="text-caption font-bold tracking-wide text-fg-2 uppercase">{children}</h3>
      {action}
    </div>
  );
}

export interface QueueProps {
  /** Tailwind background class for rows; must be opaque for the swipe-to-remove layer. */
  rowBg?: string;
  className?: string;
}

/** Now playing, the user's Next Up list, then the rest of the source context. */
export function Queue({ rowBg = 'bg-elevated', className }: QueueProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const current = usePlayerStore((s) => s.current);
  const nextUp = usePlayerStore((s) => s.nextUp);
  const queue = usePlayerStore((s) => s.queue);
  const index = usePlayerStore((s) => s.index);
  const context = usePlayerStore((s) => s.context);
  const upcoming = queue.slice(index + 1);

  if (!current) {
    return <EmptyState icon="queue" title="Nothing queued" description="Play something and it shows up here." />;
  }

  return (
    <div ref={scrollRef} className={cn('h-full overflow-y-auto px-2 pb-8', className)}>
      <SectionHeader>Now playing</SectionHeader>
      <QueueRow item={current} bg={rowBg} current removable={false} />

      {nextUp.length > 0 && (
        <>
          <SectionHeader
            action={
              <Pressable
                onClick={() => usePlayerStore.getState().clearNextUp()}
                className="rounded-full px-2 py-1 text-caption font-semibold text-accent"
              >
                Clear
              </Pressable>
            }
          >
            Next up
          </SectionHeader>
          <Reorder.Group
            as="div"
            axis="y"
            values={nextUp}
            onReorder={(items) => usePlayerStore.getState().reorderNextUp(items)}
          >
            {nextUp.map((item) => (
              <ReorderRow key={item.uid} item={item} bg={rowBg} />
            ))}
          </Reorder.Group>
        </>
      )}

      {upcoming.length > 0 && (
        <>
          <SectionHeader>
            {context ? (
              <>
                From{' '}
                {context.route ? (
                  <Link to={context.route} className="text-fg underline-offset-2 hover:underline">
                    {context.label}
                  </Link>
                ) : (
                  context.label
                )}
              </>
            ) : (
              'Up next'
            )}
          </SectionHeader>
          {upcoming.length <= REORDER_LIMIT ? (
            <Reorder.Group
              as="div"
              axis="y"
              values={upcoming}
              onReorder={(items) => usePlayerStore.getState().reorderQueue(items)}
            >
              {upcoming.map((item) => (
                <ReorderRow key={item.uid} item={item} bg={rowBg} />
              ))}
            </Reorder.Group>
          ) : (
            <VirtualList
              items={upcoming}
              estimateSize={ROW_H}
              overscan={14}
              scrollParent={scrollRef}
              getKey={(item) => item.uid}
              renderItem={(item) => <QueueRow item={item} bg={rowBg} />}
            />
          )}
        </>
      )}
    </div>
  );
}
