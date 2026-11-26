import { useReducer, useRef, useState } from 'react';
import { AnimatePresence, Reorder, motion, useDragControls } from 'motion/react';
import { useIsReducedMotion } from '../design/motion';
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
  /** In the virtualized list (fixed row offsets): a swipe-remove slides off and fades instead of collapsing. */
  virtual?: boolean;
}

/** Rows and the Next Up section open and close their height, so everything below glides. */
const EXPAND = { duration: 0.26, ease: [0.32, 0.72, 0, 1] } as const;
const COLLAPSE = { duration: 0.24, ease: [0.32, 0.72, 0, 1] } as const;
/** Overflow is clipped only while the height moves, so a lifted or dragged row's shadow is not cut off. */
const presence = (reduce: boolean) =>
  ({
    initial: { height: 0, opacity: 0, overflow: 'hidden' },
    animate: { height: 'auto', opacity: 1, transition: reduce ? { duration: 0 } : EXPAND, transitionEnd: { overflow: 'visible' } },
    exit: { height: 0, opacity: 0, overflow: 'hidden', transition: reduce ? { duration: 0 } : COLLAPSE },
  }) as const;

/**
 * Queue entry with the song menu. Removable rows (not the playing one, not a read-only remote
 * queue) also remove on a left swipe, the same action as the menu's "Remove from Queue"; rows from
 * the rest of the context also add to Next Up on a right swipe, unless the song is already there.
 */
function QueueRow({ item, bg, current, section = 'rest', readOnly, onDragStart, narrow, virtual }: RowProps) {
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
      collapse={!virtual}
      right={swipes.add ? { label: 'Queue', icon: 'queue', kind: 'add', onCommit: () => addToQueueWithUndo(track) } : undefined}
      left={swipes.remove ? { label: 'Remove', icon: 'close', kind: 'remove', onCommit: () => queueActions.remove(item.uid) } : undefined}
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
  onSettled,
}: {
  item: QueueItem;
  bg: string;
  section: Section;
  narrow?: boolean;
  onDragEnd: () => void;
  /** Its height animation ended (see Queue's relayout). */
  onSettled: () => void;
}) {
  const controls = useDragControls();
  const reduce = useIsReducedMotion();
  // See-through rows (no bg) turn opaque only while dragged, so the lifted row hides the rows under it.
  const [dragging, setDragging] = useState(false);
  return (
    <Reorder.Item
      as="div"
      value={item}
      dragListener={false}
      dragControls={controls}
      {...presence(reduce)}
      onAnimationComplete={onSettled}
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
 * Rows added, removed or moved between two orders of uids. Moved rows are the ones outside the
 * longest run kept in order, so a drag that moves one row counts 1 and a shuffle counts most rows.
 */
function rowsChanged(before: string[], after: string[]): number {
  const at = new Map(before.map((u, i) => [u, i]));
  const kept = new Set(after);
  let changed = 0;
  for (const u of before) if (!kept.has(u)) changed++;
  // Longest increasing run of old positions (patience sorting).
  const tails: number[] = [];
  let common = 0;
  for (const u of after) {
    const i = at.get(u);
    if (i === undefined) {
      changed++;
      continue;
    }
    common++;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid]! < i) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = i;
  }
  return changed + common - tails.length;
}

/** A change adding, removing or moving more rows than this renders the new list at once, without row animations. */
const ANIMATE_MAX_ROWS = 3;

/**
 * Key for a list's animated container: unchanged across small edits (a song added or removed, so
 * rows animate in and out), bumped when many rows change at once or the playing context changes
 * (a new album, shuffle), so the container remounts and the new list shows instantly.
 */
function useListGeneration(uids: string[], context: string): number {
  const [seen, setSeen] = useState({ uids, context, gen: 0 });
  const changed = rowsChanged(seen.uids, uids);
  if (!changed && context === seen.context) return seen.gen;
  const gen = changed > ANIMATE_MAX_ROWS || context !== seen.context ? seen.gen + 1 : seen.gen;
  setSeen({ uids, context, gen });
  return gen;
}


/**
 * Now playing, the user's Next Up list, then the rest of the source context. While another device
 * plays (Connect passive) it shows and edits that device's queue instead.
 */
export function Queue({ rowBg = 'bg-elevated', className, narrow }: QueueProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const reduce = useIsReducedMotion();
  // Reorder.Group reads each row's position when the row renders; a row that grew or shrank by
  // animation since then would be dragged against stale positions, so re-render once it settles.
  const [, relayout] = useReducer((n: number) => n + 1, 0);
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
  const shown = passive ? remoteContext : context;
  const contextKey = shown ? `${shown.kind}|${shown.label}|${shown.route ?? ''}` : '';
  const gens = {
    nextUp: useListGeneration(nextUp.map((i) => i.uid), contextKey),
    rest: useListGeneration(upcoming.map((i) => i.uid), contextKey),
  };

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
      <Reorder.Group key={gens[section]} as="div" axis="y" values={items} onReorder={(next) => reorder(section, next)}>
        <AnimatePresence initial={false} onExitComplete={relayout}>
          {items.map((item) => (
            <ReorderRow
              key={item.uid}
              item={item}
              bg={rowBg}
              section={section}
              narrow={narrow}
              onDragEnd={() => dropped(item.uid)}
              onSettled={relayout}
            />
          ))}
        </AnimatePresence>
      </Reorder.Group>
    ) : (
      <AnimatePresence key={gens[section]} initial={false}>
        {items.map((item) => (
          <motion.div key={item.uid} {...presence(reduce)}>
            <QueueRow item={item} bg={rowBg} section={section} narrow={narrow} readOnly />
          </motion.div>
        ))}
      </AnimatePresence>
    );

  if (!current) {
    return <EmptyState icon="queue" title="Nothing queued" description="Play something and it shows up here." />;
  }

  return (
    <div ref={scrollRef} className={cn('h-full overflow-y-auto px-2 pb-8', className)}>
      <SectionHeader>Now playing</SectionHeader>
      <QueueRow item={current} bg={rowBg} narrow={narrow} current />

      {/* The section opens and closes with its first and last song, so the context list below glides. */}
      <AnimatePresence key={gens.nextUp} initial={false}>
        {nextUp.length > 0 && (
          <motion.div key="nextUp" {...presence(reduce)}>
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
          </motion.div>
        )}
      </AnimatePresence>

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
                renderItem={(item) => <QueueRow item={item} bg={rowBg} narrow={narrow} readOnly={!editable} virtual />}
              />
            </>
          )}
        </>
      )}
      {view.more > 0 && <p className="px-3 pt-3 text-caption text-fg-3">{view.more} more</p>}
    </div>
  );
}
