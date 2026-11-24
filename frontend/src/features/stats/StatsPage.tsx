import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { motion } from 'motion/react';
import { springs, useIsReducedMotion } from '../../design/motion';
import type { PlaybackContext } from '../../player/store';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { cn } from '../../ui/cn';
import { useStatsLove, useStatsOverview } from './api';
import type { LoveStat, RangeQuery, StatsOverview } from './api';
import { RangePicker, SectionTitle, SortToggle, StatCard, Unit } from './controls';
import { formatListening, minutes } from './format';
import { AlbumRankList, ArtistRankList, GenreRankList, ListSkeleton, LoveTrackList, RankedTrackList, SeeAll } from './lists';
import { useStatsParams } from './range';
import type { StatsParams } from './range';
import { TimelineChart } from './TimelineChart';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

const TABS = ['tracks', 'artists', 'albums', 'genres'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { tracks: 'Tracks', artists: 'Artists', albums: 'Albums', genres: 'Genres' };
const PREVIEW = 10;

export function Totals({ totals, rangeName }: { totals: StatsOverview['totals']; rangeName: string }) {
  return (
    <div className="grid grid-cols-2 gap-2.5 px-4 sm:grid-cols-3 lg:grid-cols-7 lg:px-0">
      <StatCard
        className="lg:col-span-2"
        value={<>{minutes(totals.seconds).toLocaleString()}<Unit>min</Unit></>}
        label="Minutes listened"
        sub={formatListening(totals.seconds)}
      />
      <StatCard value={totals.streams.toLocaleString()} label="Streams" sub={rangeName} />
      <StatCard value={totals.tracks.toLocaleString()} label="Tracks" />
      <StatCard value={totals.artists.toLocaleString()} label="Artists" />
      <StatCard value={totals.albums.toLocaleString()} label="Albums" />
      <StatCard value={totals.daysActive.toLocaleString()} label="Days listening" />
    </div>
  );
}

function Tabs({ value, onChange }: { value: Tab; onChange: (t: Tab) => void }) {
  const reduce = useIsReducedMotion();
  return (
    <div role="tablist" aria-label="Top lists" className="flex gap-1 overflow-x-auto [scrollbar-width:none]">
      {TABS.map((t) => {
        const on = t === value;
        return (
          <Pressable
            key={t}
            role="tab"
            id={`stats-tab-${t}`}
            aria-selected={on}
            aria-controls="stats-tabpanel"
            pressScale={0.96}
            onClick={() => onChange(t)}
            className={cn('relative min-h-11 shrink-0 px-3 text-sub font-bold transition-colors', on ? 'text-fg' : 'text-fg-3 hover:text-fg-2')}
          >
            {TAB_LABEL[t]}
            {on && (
              <motion.span
                layoutId="stats-tab-underline"
                className="absolute inset-x-3 bottom-1 h-0.5 rounded-full bg-accent"
                transition={reduce ? { duration: 0 } : springs.snappy}
              />
            )}
          </Pressable>
        );
      })}
    </div>
  );
}

function TopLists({ data, params, tab }: { data: StatsOverview; params: StatsParams; tab: Tab }) {
  const [expanded, setExpanded] = useState<Partial<Record<Tab, boolean>>>({});
  const open = !!expanded[tab];
  const toggle = () => setExpanded((e) => ({ ...e, [tab]: !e[tab] }));
  const take = <T,>(xs: T[]) => (open ? xs : xs.slice(0, PREVIEW));
  const { sort, search } = params;
  const context: PlaybackContext = { kind: 'other', label: 'Your top tracks', route: `/stats${search}` };

  if (tab === 'genres') {
    if (!data.genres.length) {
      return (
        <EmptyState
          icon="disc"
          title={data.genresPartial ? 'Finding your genres…' : 'No genres yet'}
          description={
            data.genresPartial
              ? 'Genres come from MusicBrainz and fill in over a minute or two. This list updates by itself.'
              : 'MusicBrainz has no genres for the artists you played in this range.'
          }
          className="py-10"
        />
      );
    }
    return (
      <>
        {data.genresPartial && (
          <p className="px-4 pb-1 text-caption text-fg-2 lg:px-3" role="status">
            Still finding genres for some artists. This list updates by itself.
          </p>
        )}
        <GenreRankList items={take(data.genres)} sort={sort} search={search} />
        <SeeAll shown={PREVIEW} total={data.genres.length} expanded={open} onClick={toggle} />
      </>
    );
  }
  const list = tab === 'tracks' ? data.tracks : tab === 'artists' ? data.artists : data.albums;
  if (!list.length) {
    return <EmptyState icon="disc" title={`No ${TAB_LABEL[tab].toLowerCase()} in this range`} className="py-10" />;
  }
  return (
    <>
      {tab === 'tracks' && <RankedTrackList items={take(data.tracks)} sort={sort} context={context} />}
      {tab === 'artists' && <ArtistRankList items={take(data.artists)} sort={sort} search={search} />}
      {tab === 'albums' && <AlbumRankList items={take(data.albums)} sort={sort} search={search} />}
      <SeeAll shown={PREVIEW} total={list.length} expanded={open} onClick={toggle} />
    </>
  );
}

const LOVE_PREVIEW = 5;

function LoveList({ title, hint, items, empty, search, early = false }: { title: string; hint: string; items: LoveStat[]; empty: string; search: string; early?: boolean }) {
  const [open, setOpen] = useState(false);
  const context: PlaybackContext = { kind: 'other', label: title, route: `/stats${search}` };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="px-4 lg:px-3">
        <h3 className="text-sub font-bold text-fg">{title}</h3>
        <p className="text-caption text-fg-3">{hint}</p>
      </div>
      {items.length ? (
        <>
          <LoveTrackList items={open ? items : items.slice(0, LOVE_PREVIEW)} context={context} early={early} />
          <SeeAll shown={LOVE_PREVIEW} total={items.length} expanded={open} onClick={() => setOpen((o) => !o)} />
        </>
      ) : (
        <p className="px-4 py-6 text-caption text-fg-2 lg:px-3">{empty}</p>
      )}
    </div>
  );
}

/** Most loved and often skipped songs in the range (same range as the rest of the page). */
function LoveSection({ range, search }: { range: RangeQuery; search: string }) {
  const q = useStatsLove(range);
  const data = q.data;
  return (
    <section aria-labelledby="love-title" className="flex flex-col gap-2">
      <SectionTitle>
        <span id="love-title">What you actually love</span>
      </SectionTitle>
      {q.isError && !data ? (
        <p className="px-4 text-caption text-fg-2 lg:px-0">Couldn&apos;t load this part. It will try again later.</p>
      ) : !data ? (
        <ListSkeleton rows={5} />
      ) : (
        <div className="grid gap-4 lg:-mx-3 lg:grid-cols-2 lg:gap-6">
          <LoveList
            title="Most loved"
            hint="Your most streamed, with songs you skip in the first seconds moved down"
            items={data.loved}
            empty="Not enough plays yet: a song needs at least 3 streams."
            search={search}
          />
          <LoveList
            title="Often skipped early"
            hint="Songs you skip within the first 10 seconds"
            items={data.skipped}
            empty="No song skipped early 3 times or more in this range. Spotify imports add early skips after a re-import."
            early
            search={search}
          />
        </div>
      )}
    </section>
  );
}

function StatsSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-hidden="true">
      <div className="grid grid-cols-2 gap-2.5 px-4 sm:grid-cols-3 lg:grid-cols-7 lg:px-0">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className={cn('h-[92px] rounded-lg', i === 0 && 'lg:col-span-2')} />
        ))}
      </div>
      <div className="px-4 lg:px-0">
        <Skeleton className="h-[264px] rounded-lg" />
      </div>
      <ListSkeleton />
    </div>
  );
}

/** /stats */
export function StatsPage() {
  useDocumentTitle('Your stats');
  const navigate = useNavigate();
  const params = useStatsParams();
  const [sp, setSp] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(sp.get('tab') ?? '') ? (sp.get('tab') as Tab) : 'tracks';
  const setTab = (t: Tab) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (t === 'tracks') next.delete('tab');
        else next.set('tab', t);
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  const q = useStatsOverview(params.range, params.sort);
  const data = q.data;
  const refreshing = q.isFetching && q.isPlaceholderData;

  return (
    <div className="mx-auto w-full max-w-[1120px] pb-10 lg:px-8">
      <div className="flex flex-col px-4 pt-[calc(var(--safe-top)+8px)] pb-5 lg:px-0 lg:pt-8">
        <PageHeader
          title="Your stats"
          className="mb-3"
          subtitle={<span className="block first-letter:uppercase">{params.rangeName}</span>}
          actions={
            <PressableLink
              to="/library/history"
              className="hidden min-h-11 shrink-0 items-center rounded-full px-4 text-caption font-semibold text-fg-2 hover:text-fg sm:inline-flex"
            >
              Full history
            </PressableLink>
          }
        />
        <RangePicker params={params} />
      </div>

      {q.isError && !data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !data ? (
        <StatsSkeleton />
      ) : data.totals.streams === 0 ? (
        <EmptyState
          icon="clock"
          title="Nothing to show yet"
          description={
            params.preset === 0
              ? "You haven't played anything yet."
              : `No plays in ${params.preset === null ? params.rangeName : `the ${params.rangeName}`}. Try a longer range.`
          }
          action={
            <Button variant="primary" icon="search" onClick={() => void navigate('/search')}>
              Find music
            </Button>
          }
        />
      ) : (
        <div className={cn('flex flex-col gap-6 transition-opacity duration-150', refreshing && 'opacity-60')} aria-busy={refreshing}>
          {q.isError && (
            <div role="alert" className="mx-4 flex items-center justify-between gap-3 rounded-md bg-danger/15 px-4 py-3 text-caption text-danger lg:mx-0">
              <span>Couldn&apos;t load {params.rangeName}. Showing earlier numbers.</span>
              <button type="button" onClick={() => void q.refetch()} className="min-h-11 shrink-0 px-2 font-semibold underline">
                Retry
              </button>
            </div>
          )}
          <Totals totals={data.totals} rangeName={params.rangeName} />
          <div className="px-4 lg:px-0">
            <TimelineChart timeline={data.timeline} />
          </div>
          <section aria-label="Top lists" className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 lg:px-0">
              <Tabs value={tab} onChange={setTab} />
              <div className="px-2 lg:px-0">
                <SortToggle value={params.sort} onChange={params.setSort} />
              </div>
            </div>
            <div id="stats-tabpanel" role="tabpanel" aria-labelledby={`stats-tab-${tab}`} className="lg:-mx-3">
              <TopLists data={data} params={params} tab={tab} />
            </div>
          </section>
          <LoveSection range={params.range} search={params.search} />
        </div>
      )}
    </div>
  );
}
