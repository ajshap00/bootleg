import { memo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Reorder, useDragControls } from 'motion/react';
import { useToggleLike } from '../../api/mutations';
import { useIsLiked } from '../../api/queries';
import type { PlaylistEntry } from '../../api/types';
import { formatTime } from '../../player/format';
import { PlayingIndicator } from '../../player/PlayingIndicator';
import { usePlayerStore } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { ContextMenu } from '../../ui/ContextMenu';
import type { ContextMenuItem } from '../../ui/ContextMenu';
import { Icon } from '../../ui/Icons';
import { LabelChip } from '../../ui/LabelChip';
import { IconButton } from '../../ui/IconButton';
import { Pressable } from '../../ui/Pressable';
import { VirtualList } from '../../ui/VirtualList';
import { SwipeRow } from '../../ui/SwipeRow';
import { toast } from '../../ui/toast';
import { cn } from '../../ui/cn';
import { pickerStore } from './pickerStore';

function Text({ entry, active }: { entry: PlaylistEntry; active: boolean }) {
  const { track } = entry;
  return (
    <span className="min-w-0 flex-1">
      <span className={cn('block truncate text-body font-semibold', active ? 'text-accent' : 'text-fg')}>{track.title}</span>
      <span className="flex items-center gap-1.5">
        {track.labels.slice(0, 2).map((l) => (
          <LabelChip key={l} label={l} />
        ))}
        <span className="truncate text-caption text-fg-2">{track.artist}</span>
      </span>
    </span>
  );
}

export interface PlaylistTrackRowProps {
  entry: PlaylistEntry;
  onPlay: () => void;
  onRemove: () => void;
}

/** Row with swipe-left to remove and a context menu. Entries not yet confirmed by the server cannot be removed. */
function PlaylistTrackRowImpl({ entry, onPlay, onRemove }: PlaylistTrackRowProps) {
  const { track } = entry;
  const navigate = useNavigate();
  const active = usePlayerStore((s) => s.current?.track.id === track.id);
  const playing = usePlayerStore((s) => s.current?.track.id === track.id && s.playing);
  const liked = useIsLiked(track.id);
  const { toggle } = useToggleLike();
  const confirmed = entry.entryId > 0;

  const items: ContextMenuItem[] = [
    {
      label: 'Play Next',
      icon: 'next',
      onSelect: () => {
        usePlayerStore.getState().playNext([track]);
        toast('Playing next');
      },
    },
    {
      label: 'Add to Queue',
      icon: 'queue',
      onSelect: () => {
        usePlayerStore.getState().addToQueue([track]);
        toast('Added to queue');
      },
    },
    { label: liked ? 'Remove from Liked' : 'Like', icon: liked ? 'heart-filled' : 'heart', onSelect: () => toggle(track) },
    { label: 'Add to Playlist…', icon: 'plus', onSelect: () => pickerStore.getState().open([track]) },
  ];
  if (confirmed) items.push({ label: 'Remove from Playlist', icon: 'close', danger: true, onSelect: onRemove });
  if (track.artistId) items.push({ label: 'Go to Artist', icon: 'library', onSelect: () => void navigate(`/artist/${track.artistId}`) });
  if (track.albumId) items.push({ label: 'Go to Album', icon: 'library', onSelect: () => void navigate(`/album/${track.albumId}`) });

  return (
    <SwipeRow actionLabel="Remove" actionIcon="close" tone="danger" onCommit={onRemove} disabled={!confirmed}>
      <ContextMenu items={items}>
        <Pressable
          pressScale={0.985}
          onClick={onPlay}
          aria-label={`Play ${track.title} by ${track.artist}`}
          className="flex min-h-[60px] w-full items-center gap-3 rounded-sm bg-bg px-3 py-2 text-left transition-colors hover:bg-white/5"
        >
          <span className="relative shrink-0">
            <Artwork src={track.artworkUrl} shape="sm" size={44} />
            {active && (
              <span className="absolute inset-0 flex items-center justify-center rounded-sm bg-black/50">
                <PlayingIndicator playing={playing} />
              </span>
            )}
          </span>
          <Text entry={entry} active={active} />
          {liked && <Icon name="heart-filled" size={12} className="shrink-0 text-accent" aria-label="Liked" />}
          <span className="tabular shrink-0 text-caption text-fg-3">{formatTime(track.duration)}</span>
        </Pressable>
      </ContextMenu>
    </SwipeRow>
  );
}

export const PlaylistTrackRow = memo(PlaylistTrackRowImpl);

/** Above this many entries drag reorder is replaced by move up/down buttons on a virtualized list. */
const REORDER_LIMIT = 60;

const EDIT_ROW = 'relative flex min-h-[60px] items-center gap-3 rounded-sm bg-bg px-3 py-2';

interface EditActions {
  onRemove: (entryId: number) => void;
  onMove: (entryId: number, dir: -1 | 1) => void;
}

function RemoveButton({ entry, onRemove }: { entry: PlaylistEntry; onRemove: EditActions['onRemove'] }) {
  if (entry.entryId < 0) return null;
  return (
    <IconButton
      icon="close"
      label={`Remove ${entry.track.title}`}
      iconSize={18}
      className="shrink-0 text-danger hover:text-danger"
      onClick={() => onRemove(entry.entryId)}
    />
  );
}

function ReorderRow({ entry, onDragEnd, onRemove, onMove }: { entry: PlaylistEntry; onDragEnd: () => void } & EditActions) {
  const controls = useDragControls();
  return (
    <Reorder.Item
      as="div"
      value={entry}
      dragListener={false}
      dragControls={controls}
      onDragEnd={onDragEnd}
      whileDrag={{ scale: 1.02 }}
      className={EDIT_ROW}
    >
      <Artwork src={entry.track.artworkUrl} shape="sm" size={44} />
      <Text entry={entry} active={false} />
      <RemoveButton entry={entry} onRemove={onRemove} />
      <button
        type="button"
        aria-label={`Reorder ${entry.track.title}. Arrow up or down to move.`}
        onPointerDown={(e) => controls.start(e)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          onMove(entry.entryId, e.key === 'ArrowUp' ? -1 : 1);
        }}
        className="-mr-2 flex size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-full text-fg-3 active:cursor-grabbing"
      >
        <Icon name="drag-handle" size={22} />
      </button>
    </Reorder.Item>
  );
}

/** Large-list row: no layout tracking, move buttons instead of a drag handle. */
function MoveRow({ entry, first, last, onRemove, onMove }: { entry: PlaylistEntry; first: boolean; last: boolean } & EditActions) {
  return (
    <div className={EDIT_ROW}>
      <Artwork src={entry.track.artworkUrl} shape="sm" size={44} />
      <Text entry={entry} active={false} />
      <RemoveButton entry={entry} onRemove={onRemove} />
      <IconButton icon="chevron-down" label="Move up" iconSize={18} className="rotate-180" disabled={first} onClick={() => onMove(entry.entryId, -1)} />
      <IconButton icon="chevron-down" label="Move down" iconSize={18} className="-mr-2" disabled={last} onClick={() => onMove(entry.entryId, 1)} />
    </div>
  );
}

export interface ReorderListProps {
  entries: PlaylistEntry[];
  /** Persist a new order; call `done` when the request settles. */
  onCommit: (entryIds: number[], done: () => void) => void;
  onRemove: (entryId: number) => void;
}

/** Edit mode. The draft order shows instantly; the cache catches up optimistically. */
export function ReorderList({ entries, onCommit, onRemove }: ReorderListProps) {
  const [draft, setDraftState] = useState<PlaylistEntry[] | null>(null);
  const draftRef = useRef<PlaylistEntry[] | null>(null);
  const shown = draft ?? entries;

  const setDraft = (next: PlaylistEntry[] | null) => {
    draftRef.current = next;
    setDraftState(next);
  };

  const commit = () => {
    const d = draftRef.current;
    if (!d) return;
    if (d.every((e, i) => e.entryId === entries[i]?.entryId)) return setDraft(null);
    // TanStack only fires per-call callbacks for the latest mutate, so the latest report always clears the draft.
    onCommit(
      d.map((e) => e.entryId),
      () => setDraft(null),
    );
  };

  const onMove = (entryId: number, dir: -1 | 1) => {
    const cur = (draftRef.current ?? entries).slice();
    const i = cur.findIndex((e) => e.entryId === entryId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= cur.length) return;
    [cur[i], cur[j]] = [cur[j]!, cur[i]!];
    setDraft(cur);
    commit();
  };

  if (shown.length > REORDER_LIMIT) {
    return (
      <VirtualList
        items={shown}
        estimateSize={60}
        className="px-1 lg:px-5"
        getKey={(e) => e.entryId}
        renderItem={(e, i) => (
          <MoveRow entry={e} first={i === 0} last={i === shown.length - 1} onRemove={onRemove} onMove={onMove} />
        )}
      />
    );
  }

  return (
    <Reorder.Group as="div" axis="y" values={shown} onReorder={setDraft} className="flex flex-col px-1 lg:px-5">
      {shown.map((e) => (
        <ReorderRow key={e.entryId} entry={e} onDragEnd={commit} onRemove={onRemove} onMove={onMove} />
      ))}
    </Reorder.Group>
  );
}
