import { useCallback, useMemo } from 'react';
import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { springs, useIsReducedMotion } from '../../design/motion';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { PressableLink } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { VirtualList } from '../../ui/VirtualList';
import { cn } from '../../ui/cn';
import { TrackRow } from '../tracks';
import type { AlbumStat, ArtistStat, GenreStat, LoveStat, StatSort, TrackStat } from './api';
import { statsPath } from './paths';
import { formatMinutes, formatStreams, genreLabel, minutes } from './format';

interface Counted {
  streams: number;
  seconds: number;
}

/** The ranking metric first and strong, the other one quiet. */
function Counts({ item, sort, className }: { item: Counted; sort: StatSort; className?: string }) {
  const main = sort === 'streams' ? item.streams.toLocaleString() : minutes(item.seconds).toLocaleString();
  const mainUnit = sort === 'streams' ? (item.streams === 1 ? 'stream' : 'streams') : 'min';
  const other = sort === 'streams' ? formatMinutes(item.seconds) : formatStreams(item.streams);
  return (
    <span className={cn('flex shrink-0 flex-col items-end leading-tight', className)}>
      <span className="tabular text-body font-semibold text-fg">
        {main}
        <span className="ml-1 hidden text-caption font-medium text-fg-2 sm:inline">{mainUnit}</span>
      </span>
      <span className="tabular text-micro text-fg-3">
        <span className="sm:hidden">{mainUnit}</span>
        <span className="hidden sm:inline">{other}</span>
      </span>
    </span>
  );
}

function Rank({ n }: { n: number }) {
  return (
    <span
      className={cn(
        'tabular w-6 shrink-0 text-center font-bold lg:w-7',
        n <= 3 ? 'text-body text-fg' : 'text-caption text-fg-3',
      )}
    >
      {n}
    </span>
  );
}

function Bar({ ratio, index }: { ratio: number; index: number }) {
  const reduce = useIsReducedMotion();
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-white/8">
      <motion.div
        className="h-full w-full origin-left rounded-full bg-accent"
        initial={reduce ? false : { scaleX: 0 }}
        animate={{ scaleX: ratio }}
        transition={reduce ? { duration: 0 } : { ...springs.smooth, delay: Math.min(index, 8) * 0.03 }}
      />
    </div>
  );
}

const metricOf = (x: Counted, sort: StatSort) => (sort === 'streams' ? x.streams : x.seconds);

const ROW = 'flex min-h-16 w-full items-center gap-3 rounded-md px-4 py-2 text-left hover:bg-white/4 lg:px-3';

function LinkRow({ to, children, label }: { to: string; children: ReactNode; label?: string }) {
  return (
    <PressableLink to={to} aria-label={label} pressScale={0.985} className={ROW}>
      {children}
    </PressableLink>
  );
}

export function ArtistRankList({ items, sort, search }: { items: ArtistStat[]; sort: StatSort; search: string }) {
  const max = Math.max(1, ...items.map((a) => metricOf(a, sort)));
  return (
    <ol className="flex flex-col">
      {items.map((a, i) => (
        <li key={a.key}>
          <LinkRow to={statsPath.artist(a.key, search)}>
            <Rank n={a.rank} />
            <Artwork src={a.artworkUrl} shape="full" size={48} />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex items-baseline gap-2">
                <span className="truncate text-body font-semibold text-fg">{a.name}</span>
                {a.genres[0] && <span className="hidden truncate text-micro text-fg-3 sm:inline">{genreLabel(a.genres[0])}</span>}
              </div>
              <Bar ratio={metricOf(a, sort) / max} index={i} />
            </div>
            <Counts item={a} sort={sort} />
          </LinkRow>
        </li>
      ))}
    </ol>
  );
}

export function AlbumRankList({ items, sort, search }: { items: AlbumStat[]; sort: StatSort; search: string }) {
  return (
    <ol className="flex flex-col">
      {items.map((a) => (
        <li key={a.key}>
          <LinkRow to={statsPath.album(a.key, search)}>
            <Rank n={a.rank} />
            <Artwork src={a.artworkUrl} shape="sm" size={48} />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-body font-semibold text-fg">{a.title || 'Unknown album'}</span>
              <span className="truncate text-caption text-fg-2">{a.artist}</span>
            </div>
            <Counts item={a} sort={sort} />
          </LinkRow>
        </li>
      ))}
    </ol>
  );
}

function GenreTile({ genre, urls }: { genre: string; urls: string[] }) {
  if (urls.length >= 4) {
    return (
      <div className="grid size-12 shrink-0 grid-cols-2 overflow-hidden rounded-sm">
        {urls.slice(0, 4).map((u) => (
          <Artwork key={u} src={u} shape="none" size={24} />
        ))}
      </div>
    );
  }
  if (urls.length) return <Artwork src={urls[0]} shape="sm" size={48} />;
  return (
    <div className="flex size-12 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-sub font-bold text-fg" aria-hidden="true">
      {genreLabel(genre).charAt(0)}
    </div>
  );
}

export function GenreRankList({ items, sort, search }: { items: GenreStat[]; sort: StatSort; search: string }) {
  const max = Math.max(1, ...items.map((g) => metricOf(g, sort)));
  return (
    <ol className="flex flex-col">
      {items.map((g, i) => (
        <li key={g.genre}>
          <LinkRow to={statsPath.genre(g.genre, search)}>
            <Rank n={g.rank} />
            <GenreTile genre={g.genre} urls={g.artworkUrls} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="truncate text-body font-semibold text-fg">{genreLabel(g.genre)}</span>
              <span className="truncate text-caption text-fg-2">
                {g.artists.join(', ')}
                {g.artistCount > g.artists.length ? ` +${g.artistCount - g.artists.length}` : ''}
              </span>
              <Bar ratio={metricOf(g, sort) / max} index={i} />
            </div>
            <Counts item={g} sort={sort} />
          </LinkRow>
        </li>
      ))}
    </ol>
  );
}

/** Ranked tracks: tap plays from that row through the list (imported Spotify tracks resolve in
 * the engine); TrackRow supplies the ⋯ menu. Long lists virtualize. */
export function RankedTrackList({
  items,
  sort,
  context,
  virtual = false,
}: {
  items: TrackStat[];
  sort: StatSort;
  context: PlaybackContext;
  virtual?: boolean;
}) {
  const tracks = useMemo(() => items.map((t) => t.track), [items]);
  const onPlayAt = useCallback(
    (i: number) => usePlayerStore.getState().play(tracks.slice(), i, context),
    [tracks, context],
  );
  const row = (t: TrackStat, i: number) => (
    <div className="flex items-center pl-1 lg:pl-0">
      <Rank n={t.rank} />
      <div className="min-w-0 flex-1">
        <TrackRow track={t.track} index={i} onPlayAt={onPlayAt} trailing={<Counts item={t} sort={sort} className="pl-2" />} />
      </div>
    </div>
  );
  if (virtual && items.length > 60) {
    return <VirtualList items={items} estimateSize={64} getKey={(t) => t.track.id} renderItem={row} />;
  }
  return (
    <ol>
      {items.map((t, i) => (
        <li key={t.track.id}>{row(t, i)}</li>
      ))}
    </ol>
  );
}

/** Loved: streams first, early skips under them. Skipped early: "skipped early N×", the rate under it. */
function LoveCounts({ item, early }: { item: LoveStat; early: boolean }) {
  const pct = `${Math.round(item.earlySkipRate * 100)}% early skips`;
  return (
    <span className="flex shrink-0 flex-col items-end pl-2 leading-tight">
      <span className="tabular text-caption font-semibold text-fg">
        {early ? `skipped early ${item.earlySkips.toLocaleString()}×` : formatStreams(item.streams)}
      </span>
      <span className="tabular text-micro text-fg-3">{early ? formatStreams(item.streams) : item.earlySkips ? pct : 'never skipped early'}</span>
      {early && <span className="tabular text-micro text-fg-3">{pct}</span>}
    </span>
  );
}

/** Most loved / often skipped early songs: tap plays through the list; TrackRow supplies the ⋯ menu. */
export function LoveTrackList({ items, context, early = false }: { items: LoveStat[]; context: PlaybackContext; early?: boolean }) {
  const tracks = useMemo(() => items.map((t) => t.track), [items]);
  const onPlayAt = useCallback(
    (i: number) => usePlayerStore.getState().play(tracks.slice(), i, context),
    [tracks, context],
  );
  return (
    <ol>
      {items.map((t, i) => (
        <li key={t.track.id} className="flex items-center pl-1 lg:pl-0">
          <Rank n={t.rank} />
          <div className="min-w-0 flex-1">
            <TrackRow track={t.track} index={i} onPlayAt={onPlayAt} trailing={<LoveCounts item={t} early={early} />} />
          </div>
        </li>
      ))}
    </ol>
  );
}

export function SeeAll({ shown, total, onClick, expanded }: { shown: number; total: number; onClick: () => void; expanded: boolean }) {
  if (total <= shown && !expanded) return null;
  return (
    <div className="px-4 pt-1 lg:px-3">
      <button
        type="button"
        onClick={onClick}
        aria-expanded={expanded}
        className="fill-glass inline-flex min-h-11 items-center gap-1.5 rounded-full px-5 text-caption font-semibold text-fg"
      >
        {expanded ? 'Show less' : `See all ${total}`}
        <Icon name="chevron-down" size={16} className={cn('transition-transform', expanded && 'rotate-180')} />
      </button>
    </div>
  );
}

export function ListSkeleton({ rows = 6, round }: { rows?: number; round?: boolean }) {
  return (
    <div className="flex flex-col" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-16 items-center gap-3 px-4 py-2 lg:px-3">
          <Skeleton className="h-3.5 w-5 shrink-0" />
          <Skeleton className={cn('size-12 shrink-0', round ? 'rounded-full' : 'rounded-sm')} />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-3/5" />
            <Skeleton className="h-3 w-2/5" />
          </div>
          <Skeleton className="h-4 w-12 shrink-0" />
        </div>
      ))}
    </div>
  );
}
