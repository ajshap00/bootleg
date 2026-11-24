import { useMemo } from 'react';
import { useParams } from 'react-router';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { EmptyState } from '../../ui/EmptyState';
import { cn } from '../../ui/cn';
import { useGenreStats } from './api';
import { StatCard, Unit } from './controls';
import { DrillError, DrillHeader, DrillSection, DrillSkeleton } from './drill';
import { formatListening, genreLabel, minutes } from './format';
import { ArtistRankList, RankedTrackList } from './lists';
import { PAGE, statsPath } from './paths';
import { useStatsParams } from './range';
import { TimelineChart } from './TimelineChart';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

function Mosaic({ urls, genre }: { urls: string[]; genre: string }) {
  if (urls.length >= 4) {
    return (
      <div className="grid aspect-square w-full grid-cols-2 overflow-hidden rounded-lg">
        {urls.slice(0, 4).map((u) => (
          <Artwork key={u} src={u} shape="none" />
        ))}
      </div>
    );
  }
  if (urls.length) return <Artwork src={urls[0]} shape="lg" />;
  return (
    <div className="flex aspect-square w-full items-center justify-center rounded-lg bg-accent-soft text-[64px] font-extrabold text-fg" aria-hidden="true">
      {genreLabel(genre).charAt(0)}
    </div>
  );
}

/** /stats/genre/:genre — the artists you played in a genre, and their top tracks. */
export function GenreStatsPage() {
  const { genre = '' } = useParams();
  const params = useStatsParams();
  const q = useGenreStats(genre, params.range, params.sort);
  const data = q.data;
  useDocumentTitle(genreLabel(genre));
  const context = useMemo<PlaybackContext>(
    () => ({ kind: 'other', label: genreLabel(genre), route: statsPath.genre(genre, params.search) }),
    [genre, params.search],
  );

  if (q.isError && !data) {
    return <div className={PAGE}><DrillError error={q.error} onRetry={() => void q.refetch()} what="genre" search={params.search} /></div>;
  }
  if (!data) return <div className={PAGE}><DrillSkeleton /></div>;

  const { totals } = data;
  const refreshing = q.isFetching && q.isPlaceholderData;
  return (
    <div className={PAGE}>
      <DrillHeader
        params={params}
        eyebrow="Genre"
        title={genreLabel(data.genre.genre)}
        artwork={<Mosaic urls={data.genre.artworkUrls} genre={data.genre.genre} />}
        meta={
          data.genre.rank > 0 ? (
            <>
              <span className="font-semibold text-fg">#{data.genre.rank}</span> of your genres · {params.rangeName}
            </>
          ) : (
            <>Not played in the {params.rangeName}</>
          )
        }
      />
      <div className={cn('flex flex-col gap-6 transition-opacity duration-150', refreshing && 'opacity-60')} aria-busy={refreshing}>
        {data.genresPartial && (
          <p role="status" className="px-4 text-caption text-fg-2 lg:px-0">
            Still finding genres for some artists, so this page may grow. It updates by itself.
          </p>
        )}
        <div className="grid grid-cols-2 gap-2.5 px-4 sm:grid-cols-4 lg:px-0">
          <StatCard value={totals.streams.toLocaleString()} label="Streams" />
          <StatCard value={<>{minutes(totals.seconds).toLocaleString()}<Unit>min</Unit></>} label="Minutes" sub={formatListening(totals.seconds)} />
          <StatCard value={totals.artists.toLocaleString()} label="Artists" />
          <StatCard value={totals.tracks.toLocaleString()} label="Tracks" />
        </div>
        {totals.streams === 0 ? (
          <EmptyState icon="disc" title="No plays in this genre" description="Pick a longer range, or check back once genres have loaded." />
        ) : (
          <>
            <div className="px-4 lg:px-0">
              <TimelineChart timeline={data.timeline} title={`${genreLabel(data.genre.genre)} over time`} />
            </div>
            <DrillSection title={`Artists · ${data.artists.length}`} params={params}>
              <ArtistRankList items={data.artists} sort={params.sort} search={params.search} />
            </DrillSection>
            <DrillSection title="Top tracks" params={params} sortable={false}>
              <RankedTrackList items={data.tracks} sort={params.sort} context={context} virtual />
            </DrillSection>
          </>
        )}
      </div>
    </div>
  );
}
