import { useMemo } from 'react';
import { useParams } from 'react-router';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icons';
import { PressableLink } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { useArtistStats } from './api';
import { StatCard, Unit } from './controls';
import { DrillError, DrillHeader, DrillSection, DrillSkeleton } from './drill';
import { formatListening, genreLabel, minutes } from './format';
import { AlbumRankList, RankedTrackList } from './lists';
import { LINK_PILL, PAGE, statsPath } from './paths';
import { useStatsParams } from './range';
import { TimelineChart } from './TimelineChart';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

/** /stats/artist/:key — your listening for one artist. */
export function ArtistStatsPage() {
  const { key = '' } = useParams();
  const params = useStatsParams();
  const q = useArtistStats(key, params.range, params.sort);
  const data = q.data;
  useDocumentTitle(data?.artist.name);
  const context = useMemo<PlaybackContext>(
    () => ({ kind: 'other', label: data ? `Your top ${data.artist.name}` : 'Your stats', route: statsPath.artist(key, params.search) }),
    [data, key, params.search],
  );

  if (q.isError && !data) {
    return <div className={PAGE}><DrillError error={q.error} onRetry={() => void q.refetch()} what="artist" search={params.search} /></div>;
  }
  if (!data) return <div className={PAGE}><DrillSkeleton round /></div>;

  const { artist, totals } = data;
  const refreshing = q.isFetching && q.isPlaceholderData;
  return (
    <div className={PAGE}>
      <DrillHeader
        params={params}
        firstPlayed={data.firstPlayed}
        lastPlayed={data.lastPlayed}
        eyebrow="Your stats for"
        title={artist.name}
        artwork={<Artwork src={artist.artworkUrl} alt="" shape="full" priority />}
        meta={
          artist.rank > 0 ? (
            <>
              <span className="font-semibold text-fg">#{artist.rank}</span> of {data.artistCount.toLocaleString()} artists · {params.rangeName}
            </>
          ) : (
            <>Not played in the {params.rangeName}</>
          )
        }
        actions={
          <>
            {artist.artistId && (
              <PressableLink to={`/artist/${artist.artistId}`} state={{ art: artist.artworkUrl, name: artist.name }} className={LINK_PILL}>
                <Icon name="artist" size={16} /> Artist page
              </PressableLink>
            )}
            {artist.genres.map((g) => (
              <PressableLink key={g} to={statsPath.genre(g, params.search)} className={cn(LINK_PILL, 'text-fg-2')}>
                {genreLabel(g)}
              </PressableLink>
            ))}
          </>
        }
      />
      <div className={cn('flex flex-col gap-6 transition-opacity duration-150', refreshing && 'opacity-60')} aria-busy={refreshing}>
        <div className="grid grid-cols-2 gap-2.5 px-4 sm:grid-cols-4 lg:px-0">
          <StatCard value={totals.streams.toLocaleString()} label="Streams" />
          <StatCard value={<>{minutes(totals.seconds).toLocaleString()}<Unit>min</Unit></>} label="Minutes" sub={formatListening(totals.seconds)} />
          <StatCard value={totals.tracks.toLocaleString()} label="Tracks" />
          <StatCard value={totals.albums.toLocaleString()} label="Albums" />
        </div>
        {totals.streams === 0 ? (
          <EmptyState icon="clock" title="No plays in this range" description="Pick a longer range to see your history with this artist." />
        ) : (
          <>
            <div className="px-4 lg:px-0">
              <TimelineChart timeline={data.timeline} title={`${artist.name} over time`} />
            </div>
            <DrillSection title={`Your top tracks · ${data.tracks.length}`} params={params}>
              <RankedTrackList items={data.tracks} sort={params.sort} context={context} virtual />
            </DrillSection>
            {data.albums.length > 0 && (
              <DrillSection title="Your top albums" params={params} sortable={false}>
                <AlbumRankList items={data.albums} sort={params.sort} search={params.search} />
              </DrillSection>
            )}
          </>
        )}
      </div>
    </div>
  );
}

