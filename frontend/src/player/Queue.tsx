import { useRef } from 'react';
import { Reorder, useDragControls } from 'motion/react';
import { Artwork } from '../ui/Artwork';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icons';
import { Pressable } from '../ui/Pressable';
import { ContextMenuTrigger } from '../ui/ContextMenu';
import { TrackMenu } from '../features/tracks/TrackMenu';
import { VirtualList } from '../ui/VirtualList';
import { cn } from '../ui/cn';
import { formatTime } from './format';
import { ContextLink } from './TrackLinks';
import { ExplicitBadge } from '../ui/ExplicitBadge';
import { DownloadedMark } from '../features/downloads/DownloadedMark';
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
}

/** Queue entry with the song menu ("Remove from Queue" lives there, not behind a swipe). */
function QueueRow({ item, bg, current, onHandleDown }: RowProps) {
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
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={cn('truncate text-body font-semibold', current ? 'text-accent' : 'text-fg')}>{track.title}</span>
            <ExplicitBadge explicit={track.explicit} />
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <DownloadedMark videoId={track.videoId} />
            <span className="truncate text-caption text-fg-2">{track.artist}</span>
          </span>
        </span>
        {current ? (
          <PlayingIndicator playing={playing} />
        ) : (
          <span className="tabular text-caption text-fg-3">{formatTime(track.duration)}</span>
        )}
      </Pressable>
      <ContextMenuTrigger label={`More options for ${track.title}`} />
      {onHandleDown && (
        <div
          aria-label="Drag to reorder"
          role="button"
          tabIndex={-1}
          onPointerDown={(e) => {
            // Not a long-press for the song menu: holding the handle before dragging is normal.
            e.stopPropagation();
            onHandleDown(e);
          }}
          className="flex size-11 shrink-0 cursor-grab items-center justify-center text-fg-3 active:cursor-grabbing"
          style={{ touchAction: 'none' }}
        >
          <Icon name="drag-handle" size={20} />
        </div>
      )}
    </div>
  );
  return (
    <TrackMenu track={track} queueUid={item.uid}>
      {body}
    </TrackMenu>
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
  /** Tailwind background class for rows; opaque so a dragged row hides the rows under it. */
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
      <QueueRow item={current} bg={rowBg} current />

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
                From <ContextLink fallback="" closeOverlay className="text-fg" />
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
