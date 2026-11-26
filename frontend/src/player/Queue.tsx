import { useRef, useState } from 'react';
import { Reorder, useDragControls } from 'motion/react';
import { Artwork } from '../ui/Artwork';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icons';
import { Pressable } from '../ui/Pressable';
import { ContextMenuTrigger } from '../ui/ContextMenu';
import { TrackMenu } from '../features/tracks/TrackMenu';
import { VirtualList } from '../ui/VirtualList';
import { SwipeRow } from '../ui/SwipeRow';
import { addToQueueWithUndo } from '../features/tracks/trackMenuItems';
import { cn } from '../ui/cn';
import { trackDuration } from '../features/tracks/duration';
import { ContextLink } from './TrackLinks';
import { ExplicitBadge } from '../ui/ExplicitBadge';
import { DownloadedMark } from '../features/downloads/DownloadedMark';
import { PlayingIndicator } from './PlayingIndicator';
import { queueActions, useConnect, useDisplayContext, useDisplayPlaying, usePassive } from './connect';
import { usePlayerStore } from './store';
import { useQueueView } from './queueView';
import { queueRowSwipes } from './queueRowSwipes';
import { useInNextUp } from './useInNextUp';
import type { QueueItem } from './store';

/** Above this many upcoming tracks the context list is virtualized and loses drag-reorder. */
const REORDER_LIMIT = 60;
const ROW_H = 60;

interface RowProps {
  item: QueueItem;
  bg: string;
  current?: boolean;
  /** Next Up or the rest of the context; picks the row's swipes (see queueRowSwipes). */
  section?: Section;
  /** Another device's queue that cannot be edited from here (it publishes no entry ids). */
  readOnly?: boolean;
  /** Starts a reorder drag, from the handle at once or from the row after a hold; omit for a fixed row. */
  onDragStart?: (e: PointerEvent | React.PointerEvent) => void;
  /** Narrow panel: no duration, and the drag handle only on hover or focus, so titles keep their room. */
  narrow?: boolean;
}

/**
 * Queue entry with the song menu. Removable rows (not the playing one, not a read-only remote
 * queue) also remove on a left swipe, the same action as the menu's "Remove from Queue"; rows from
 * the rest of the context also add to Next Up on a right swipe, unless the song is already there.
 */
function QueueRow({ item, bg, current, section = 'rest', readOnly, onDragStart, narrow }: RowProps) {
  const playing = useDisplayPlaying();
  const { track } = item;
  const inNextUp = useInNextUp(track.id);
  const duration = narrow ? null : trackDuration(track.duration);
  const body = (
    <div className={cn('group/qrow flex h-[60px] items-center gap-1 rounded-sm pr-1 pl-2', bg)}>
      <Pressable
        pressScale={0.99}
        onClick={() => queueActions.jump(item.uid)}
        disabled={current || readOnly}
        className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-100"
      >
        <span className="relative shrink-0">
          <Artwork src={track.artworkUrl} shape="sm" size={44} />
          {current && (
            <span className="absolute inset-0 flex items-center justify-center rounded-sm bg-black/50">
              <PlayingIndicator playing={playing} />
            </span>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-body font-semibold', current ? 'text-accent' : 'text-fg')}>{track.title}</span>
          <span className="flex min-w-0 items-center gap-1.5">
            <DownloadedMark track={track} />
            <ExplicitBadge explicit={track.explicit} />
            <span className="truncate text-caption text-fg-2">{track.artist}</span>
          </span>
        </span>
        {/* Phones under 375px wide drop it too: the title needs the room more. */}
        {!current && duration && <span className="tabular text-caption text-fg-3 max-[374px]:hidden">{duration}</span>}
      </Pressable>
      <ContextMenuTrigger label={`More options for ${track.title}`} />
      {onDragStart && (
        <div
          aria-label="Drag to reorder"
          role="button"
          tabIndex={-1}
          onPointerDown={(e) => {
            // Not a long-press for the song menu: holding the handle before dragging is normal.
            e.stopPropagation();
            onDragStart(e);
          }}
          className={cn(
            'size-11 shrink-0 cursor-grab items-center justify-center text-fg-3 active:cursor-grabbing',
            // Collapsed (not just transparent) so the title gets the width; no-hover devices always show it.
            narrow ? 'hidden group-hover/qrow:flex group-focus-within/qrow:flex [@media(hover:none)]:flex' : 'flex',
          )}
          style={{ touchAction: 'none' }}
        >
          <Icon name="drag-handle" size={20} />
        </div>
      )}
    </div>
  );
  const removable = !current && !readOnly;
  const menu = (
    <TrackMenu track={track} queueUid={removable ? item.uid : undefined} onHoldDrag={onDragStart}>
      {body}
    </TrackMenu>
  );
  if (!removable) return menu;
  const swipes = queueRowSwipes(section, true, inNextUp);
  // The opaque bg on the swipe layer too, so SwipeRow treats the row as solid; a see-through row
  // (no bg) gets SwipeRow's own opaque bg only while displaced.
  return (
    <SwipeRow
      className={bg || undefined}
      right={swipes.add ? { label: 'Queue', icon: 'queue', onCommit: () => addToQueueWithUndo(track) } : undefined}
      left={
        swipes.remove
          ? { label: 'Remove', icon: 'close', tone: 'danger', commitOnLand: true, onCommit: () => queueActions.remove(item.uid) }
          : undefined
      }
    >
      {menu}
    </SwipeRow>
  );
}

function ReorderRow({
  item,
  bg,
  section,
  narrow,
  onDragEnd,
}: {
  item: QueueItem;
  bg: string;
  section: Section;
  narrow?: boolean;
  onDragEnd: () => void;
}) {
  const controls = useDragControls();
  // See-through rows (no bg) turn opaque only while dragged, so the lifted row hides the rows under it.
  const [dragging, setDragging] = useState(false);
  return (
    <Reorder.Item
      as="div"
      value={item}
      dragListener={false}
      dragControls={controls}
      onDragStart={() => setDragging(true)}
      onDragEnd={() => {
        setDragging(false);
        onDragEnd();
      }}
      whileDrag={{ scale: 1.02, boxShadow: '0 12px 32px rgb(0 0 0 / 0.5)', zIndex: 2 }}
      className={cn('relative rounded-sm', dragging && !bg && 'bg-elevated')}
    >
      <QueueRow item={item} bg={bg} section={section} narrow={narrow} onDragStart={(e) => controls.start(e)} />
    </Reorder.Item>
  );
}

/** `label` replaces the heading's name when its content holds a link whose own name would leak into it. */
function SectionHeader({ children, action, label }: { children: React.ReactNode; action?: React.ReactNode; label?: string }) {
  return (
    <div className="flex items-center justify-between px-3 pt-5 pb-1">
      <h3 aria-label={label} className="text-caption font-bold tracking-wide text-fg-2 uppercase">
        {children}
      </h3>
      {action}
    </div>
  );
}

export interface QueueProps {
  /**
   * Tailwind background class for rows; opaque so a dragged row hides the rows under it. An empty
   * string leaves rows see-through (a glass sheet): they turn opaque only while dragged or swiped.
   */
  rowBg?: string;
  className?: string;
  /** The desktop side panel: see RowProps.narrow. */
  narrow?: boolean;
}

type Section = 'nextUp' | 'rest';


/**
 * Now playing, the user's Next Up list, then the rest of the source context. While another device
 * plays (Connect passive) it shows and edits that device's queue instead.
 */
export function Queue({ rowBg = 'bg-elevated', className, narrow }: QueueProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const passive = usePassive();
  const context = usePlayerStore((s) => s.context);
  const remoteContext = useConnect((c) => c.remote?.context ?? null);
  // A remote drag reorders a copy; the drop sends one move instead of one per swap.
  const [drag, setDrag] = useState<{ section: Section; items: QueueItem[] } | null>(null);

  const view = useQueueView();
  const { current, editable } = view;
  const nextUp = drag?.section === 'nextUp' ? drag.items : view.nextUp;
  const upcoming = drag?.section === 'rest' ? drag.items : view.rest;
  const hasContext = passive ? remoteContext !== null : context !== null;
  const contextLabel = useDisplayContext()?.label;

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
          <ReorderRow key={item.uid} item={item} bg={rowBg} section={section} narrow={narrow} onDragEnd={() => dropped(item.uid)} />
        ))}
      </Reorder.Group>
    ) : (
      items.map((item) => <QueueRow key={item.uid} item={item} bg={rowBg} section={section} narrow={narrow} readOnly />)
    );

  if (!current) {
    return <EmptyState icon="queue" title="Nothing queued" description="Play something and it shows up here." />;
  }

  return (
    <div ref={scrollRef} className={cn('h-full overflow-y-auto px-2 pb-8', className)}>
      <SectionHeader>Now playing</SectionHeader>
      <QueueRow item={current} bg={rowBg} narrow={narrow} current />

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
          <SectionHeader label={hasContext && contextLabel ? `From ${contextLabel}` : undefined}>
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
            <>
              {editable && <p className="px-3 pb-1 text-caption text-fg-3">{`Drag to reorder is off past ${REORDER_LIMIT} songs`}</p>}
              <VirtualList
                items={upcoming}
                estimateSize={ROW_H}
                overscan={14}
                scrollParent={scrollRef}
                getKey={(item) => item.uid}
                renderItem={(item) => <QueueRow item={item} bg={rowBg} narrow={narrow} readOnly={!editable} />}
              />
            </>
          )}
        </>
      )}
      {view.more > 0 && <p className="px-3 pt-3 text-caption text-fg-3">{view.more} more</p>}
    </div>
  );
}
