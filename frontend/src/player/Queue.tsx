import { useRef, useState } from 'react';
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
import { queueActions, useConnect, useDisplayPlaying, usePassive, useRemoteQueue } from './connect';
import type { RemoteQueueView } from './connect';
import { usePlayerStore } from './store';
import type { QueueItem } from './store';

/** Above this many upcoming tracks the context list is virtualized and loses drag-reorder. */
const REORDER_LIMIT = 60;
const ROW_H = 60;

interface RowProps {
  item: QueueItem;
  bg: string;
  current?: boolean;
  /** Another device's queue that cannot be edited from here (it publishes no entry ids). */
  readOnly?: boolean;
  /** Pointer-down handler for the drag handle; omit to hide the handle. */
  onHandleDown?: (e: React.PointerEvent) => void;
}

/** Queue entry with the song menu ("Remove from Queue" lives there, not behind a swipe). */
function QueueRow({ item, bg, current, readOnly, onHandleDown }: RowProps) {
  const playing = useDisplayPlaying();
  const { track } = item;
  const body = (
    <div className={cn('flex h-[60px] items-center gap-1 rounded-sm pr-1 pl-2', bg)}>
      <Pressable
        pressScale={0.99}
        onClick={() => queueActions.jump(item.uid)}
        disabled={current || readOnly}
        className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-100"
      >
        <Artwork src={track.artworkUrl} shape="sm" size={44} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={cn('truncate text-body font-semibold', current ? 'text-accent' : 'text-fg')}>{track.title}</span>
            <ExplicitBadge explicit={track.explicit} />
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <DownloadedMark track={track} />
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
    <TrackMenu track={track} queueUid={current || readOnly ? undefined : item.uid}>
      {body}
    </TrackMenu>
  );
}

function ReorderRow({ item, bg, onDragEnd }: { item: QueueItem; bg: string; onDragEnd: () => void }) {
  const controls = useDragControls();
  return (
    <Reorder.Item
      as="div"
      value={item}
      dragListener={false}
      dragControls={controls}
      onDragEnd={onDragEnd}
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

type Section = 'nextUp' | 'rest';

/**
 * Now playing, the user's Next Up list, then the rest of the source context. While another device
 * plays (Connect passive) it shows and edits that device's queue instead.
 */
export function Queue({ rowBg = 'bg-elevated', className }: QueueProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const passive = usePassive();
  const remote = useRemoteQueue();
  const localCurrent = usePlayerStore((s) => s.current);
  const localNextUp = usePlayerStore((s) => s.nextUp);
  const queue = usePlayerStore((s) => s.queue);
  const index = usePlayerStore((s) => s.index);
  const context = usePlayerStore((s) => s.context);
  const remoteContext = useConnect((c) => c.remote?.context ?? null);
  // A remote drag reorders a copy; the drop sends one move instead of one per swap.
  const [drag, setDrag] = useState<{ section: Section; items: QueueItem[] } | null>(null);

  const view: RemoteQueueView = passive
    ? remote
    : { current: localCurrent, nextUp: localNextUp, rest: queue.slice(index + 1), more: 0, editable: true };
  const { current, editable } = view;
  const nextUp = drag?.section === 'nextUp' ? drag.items : view.nextUp;
  const upcoming = drag?.section === 'rest' ? drag.items : view.rest;
  const hasContext = passive ? remoteContext !== null : context !== null;

  const reorder = (section: Section, items: QueueItem[]) => {
    if (!passive) {
      const store = usePlayerStore.getState();
      if (section === 'nextUp') store.reorderNextUp(items);
      else store.reorderQueue(items);
      return;
    }
    setDrag({ section, items });
  };
  const dropped = (uid: string) => {
    setDrag(null);
    const at = drag ? drag.items.findIndex((i) => i.uid === uid) : -1;
    if (passive && at >= 0) queueActions.move(uid, at);
  };
  const rows = (section: Section, items: QueueItem[]) =>
    editable ? (
      <Reorder.Group as="div" axis="y" values={items} onReorder={(next) => reorder(section, next)}>
        {items.map((item) => (
          <ReorderRow key={item.uid} item={item} bg={rowBg} onDragEnd={() => dropped(item.uid)} />
        ))}
      </Reorder.Group>
    ) : (
      items.map((item) => <QueueRow key={item.uid} item={item} bg={rowBg} readOnly />)
    );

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
              editable && (
                <Pressable
                  onClick={() => queueActions.clearNextUp()}
                  className="rounded-full px-2 py-1 text-caption font-semibold text-accent"
                >
                  Clear
                </Pressable>
              )
            }
          >
            Next up
          </SectionHeader>
          {rows('nextUp', nextUp)}
        </>
      )}

      {upcoming.length > 0 && (
        <>
          <SectionHeader>
            {hasContext ? (
              <>
                From <ContextLink fallback="" closeOverlay className="text-fg" />
              </>
            ) : (
              'Up next'
            )}
          </SectionHeader>
          {upcoming.length <= REORDER_LIMIT ? (
            rows('rest', upcoming)
          ) : (
            <VirtualList
              items={upcoming}
              estimateSize={ROW_H}
              overscan={14}
              scrollParent={scrollRef}
              getKey={(item) => item.uid}
              renderItem={(item) => <QueueRow item={item} bg={rowBg} readOnly={!editable} />}
            />
          )}
        </>
      )}
      {view.more > 0 && <p className="px-3 pt-3 text-caption text-fg-3">{view.more} more</p>}
    </div>
  );
}
