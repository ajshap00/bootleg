import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { motion } from 'motion/react';
import { useStats } from '../../api/queries';
import type { Stats } from '../../api/types';
import { springs, useIsReducedMotion } from '../../design/motion';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { Skeleton, SkeletonTrackRow } from '../../ui/Skeleton';
import { cn } from '../../ui/cn';
import { TrackRow } from '../tracks';
import { formatListening } from './format';

/** `0` = all time (the API's `days=0`). */
const RANGES = [7, 30, 90, 180, 365, 0] as const;
const RANGE_LABEL: Record<(typeof RANGES)[number], string> = { 7: '1W', 30: '1M', 90: '3M', 180: '6M', 365: '1Y', 0: 'All' };
type Range = (typeof RANGES)[number];

function RangeToggle({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const reduce = useIsReducedMotion();
  return (
    <div role="radiogroup" aria-label="Time range" className="relative inline-flex self-start rounded-full bg-surface-high p-1">
      {RANGES.map((r) => {
        const on = r === value;
        return (
          <Pressable
            key={r}
            role="radio"
            aria-checked={on}
            aria-label={r === 0 ? 'All time' : `Last ${r} days`}
            pressScale={0.95}
            onClick={() => onChange(r)}
            className={cn(
              'relative min-h-11 min-w-12 rounded-full px-3 text-caption font-semibold transition-colors',
              on ? 'text-on-accent' : 'text-fg-2 hover:text-fg',
            )}
          >
            {on && (
              <motion.span
                layoutId="stats-range-pill"
                className="absolute inset-0 rounded-full bg-accent"
                transition={reduce ? { duration: 0 } : springs.snappy}
              />
            )}
            <span className="relative">{RANGE_LABEL[r]}</span>
          </Pressable>
        );
      })}
    </div>
  );
}

function BigNumber({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg bg-surface-high px-5 py-4">
      <span className="tabular text-[32px] leading-10 font-extrabold tracking-tight whitespace-nowrap text-fg lg:text-[40px] lg:leading-[44px]">
        {value.split(/(\d[\d,.]*)/).map((part, i) =>
          i % 2 === 1 ? part : part ? <span key={i} className="text-[0.55em] font-bold text-fg-2">{part}</span> : null,
        )}
      </span>
      <span className="text-caption text-fg-2">{label}</span>
    </div>
  );
}

function ArtistBar({ ratio, index }: { ratio: number; index: number }) {
  const reduce = useIsReducedMotion();
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
      <motion.div
        className="h-full w-full origin-left rounded-full bg-accent"
        initial={reduce ? { opacity: 0 } : { scaleX: 0 }}
        animate={reduce ? { opacity: 1 } : { scaleX: ratio }}
        transition={reduce ? { duration: 0.15 } : { ...springs.smooth, delay: Math.min(index, 8) * 0.04 }}
        style={reduce ? { scaleX: ratio } : undefined}
      />
    </div>
  );
}

function TopArtists({ artists }: { artists: Stats['topArtists'] }) {
  const max = Math.max(1, ...artists.map((a) => a.plays));
  return (
    <ol className="flex flex-col">
      {artists.map((a, i) => {
        const body = (
          <>
            <span className="tabular w-5 shrink-0 text-center text-caption font-medium text-fg-3">{i + 1}</span>
            <Artwork src={a.artworkUrl} shape="full" size={48} />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="truncate text-body font-semibold text-fg">{a.artist}</span>
                <span className="tabular shrink-0 text-caption text-fg-2">
                  {a.plays} {a.plays === 1 ? 'play' : 'plays'}
                </span>
              </div>
              <ArtistBar ratio={a.plays / max} index={i} />
            </div>
          </>
        );
        const row = 'flex min-h-16 w-full items-center gap-3 px-4 py-2 lg:px-0';
        return (
          <li key={a.artist}>
            {a.artistId ? (
              <PressableLink to={`/artist/${a.artistId}`} state={{ art: a.artworkUrl }} className={cn(row, 'rounded-md text-left')}>
                {body}
              </PressableLink>
            ) : (
              <div className={row}>{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function StatsSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-hidden="true">
      <div className="flex gap-3 px-4 lg:px-8">
        <Skeleton className="h-24 flex-1 rounded-lg" />
        <Skeleton className="h-24 flex-1 rounded-lg" />
      </div>
      <div className="flex flex-col gap-3 px-4 lg:px-8">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="size-12 shrink-0 rounded-full" />
            <Skeleton className="h-3.5 flex-1" />
          </div>
        ))}
      </div>
      <div>
        {Array.from({ length: 4 }, (_, i) => (
          <SkeletonTrackRow key={i} />
        ))}
      </div>
    </div>
  );
}

const CONTEXT: PlaybackContext = { kind: 'other', label: 'Top tracks', route: '/stats' };

/** /stats */
export function StatsPage() {
  const navigate = useNavigate();
  const [days, setDays] = useState<Range>(30);
  const q = useStats(days);
  const data = q.data;
  const tracks = useMemo(() => (data?.topTracks ?? []).map((t) => t.track), [data]);
  const refreshing = q.isFetching && q.isPlaceholderData;

  return (
    <div className="pb-8">
      <div className="flex flex-col gap-4 px-4 pt-[calc(var(--safe-top)+12px)] pb-4 lg:px-8 lg:pt-8">
        <h1 className="text-display font-extrabold text-fg">Your stats</h1>
        <RangeToggle value={days} onChange={setDays} />
      </div>

      {q.isError && !data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !data ? (
        <StatsSkeleton />
      ) : data.totalPlays === 0 ? (
        <EmptyState
          icon="clock"
          title="Nothing to show yet"
          description={days === 0 ? "You haven't played anything yet." : `You have not played anything in the last ${days} days.`}
          action={<Button variant="primary" icon="search" onClick={() => void navigate('/search')}>Find music</Button>}
        />
      ) : (
        <div className={cn('flex flex-col gap-8 transition-opacity duration-150', refreshing && 'opacity-60')}>
          {q.isError && (
            <div role="alert" className="mx-4 flex items-center justify-between gap-3 rounded-md bg-danger/15 px-4 py-3 text-caption text-danger lg:mx-8">
              <span>Couldn&apos;t load {days === 0 ? 'all-time stats' : `the last ${days} days`}. Showing earlier numbers.</span>
              <button type="button" onClick={() => void q.refetch()} className="min-h-11 shrink-0 px-2 font-semibold underline">
                Retry
              </button>
            </div>
          )}
          <div className="flex gap-3 px-4 lg:px-8">
            <BigNumber value={formatListening(data.totalSeconds)} label="Listening time" />
            <BigNumber value={data.totalPlays.toLocaleString()} label="Plays" />
          </div>

          {data.topArtists.length > 0 && (
            <section className="lg:px-8">
              <h2 className="px-4 pb-1 text-heading font-bold text-fg lg:px-0">Your top artists</h2>
              <TopArtists artists={data.topArtists} />
            </section>
          )}

          {data.topTracks.length > 0 && (
            <section>
              <h2 className="px-4 pb-1 text-heading font-bold text-fg lg:px-8">Top tracks</h2>
              <ol>
                {data.topTracks.map((t, i) => (
                  <li key={t.track.id}>
                    <TrackRow
                      track={t.track}
                      number={i + 1}
                      onPlay={() => usePlayerStore.getState().play(tracks.slice(), i, CONTEXT)}
                      trailing={
                        <span className="tabular shrink-0 text-caption text-fg-3">{t.plays}×</span>
                      }
                    />
                  </li>
                ))}
              </ol>
            </section>
          )}

          <div className="px-4 lg:px-8">
            <PressableLink
              to="/library/history"
              className="inline-flex min-h-11 items-center rounded-full bg-surface-high px-5 text-body font-semibold text-fg hover:bg-surface-hover"
            >
              See full history
            </PressableLink>
          </div>
        </div>
      )}
    </div>
  );
}
