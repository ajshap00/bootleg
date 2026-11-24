import { useMemo } from 'react';
import { useParams } from 'react-router';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icons';
import { PressableLink } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { useAlbumStats } from './api';
import { StatCard, Unit } from './controls';
import { DrillError, DrillHeader, DrillSection, DrillSkeleton } from './drill';
import { formatListening, minutes } from './format';
import { RankedTrackList } from './lists';
import { LINK_PILL, PAGE, statsPath } from './paths';
import { useStatsParams } from './range';
import { TimelineChart } from './TimelineChart';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

/** /stats/album/:key — your listening for one album. */
export function AlbumStatsPage() {
  const { key = '' } = useParams();
  const params = useStatsParams();
  const q = useAlbumStats(key, params.range, params.sort);
  const data = q.data;
  useDocumentTitle(data?.album.title);
  const context = useMemo<PlaybackContext>(
    () => ({ kind: 'other', label: data?.album.title || 'Your stats', route: statsPath.album(key, params.search) }),
    [data, key, params.search],
  );

  if (q.isError && !data) {
    return <div className={PAGE}><DrillError error={q.error} onRetry={() => void q.refetch()} what="album" search={params.search} /></div>;
  }
  if (!data) return <div className={PAGE}><DrillSkeleton /></div>;

  const { album, totals } = data;
  const refreshing = q.isFetching && q.isPlaceholderData;
  return (
    <div className={PAGE}>
      <DrillHeader
        params={params}
        firstPlayed={data.firstPlayed}
        lastPlayed={data.lastPlayed}
        eyebrow="Your stats for"
        title={album.title || 'Unknown album'}
        artwork={<Artwork src={album.artworkUrl} alt="" shape="lg" priority />}
        meta={
          <>
            <PressableLink to={statsPath.artist(album.artistKey, params.search)} className="font-semibold text-fg hover:underline">
              {album.artist}
            </PressableLink>
            {album.rank > 0 ? (
              <> · #{album.rank} of {data.albumCount.toLocaleString()} albums</>
            ) : (
              <> · not played in the {params.rangeName}</>
            )}
          </>
        }
        actions={
          album.albumId ? (
            <PressableLink to={`/album/${album.albumId}`} className={LINK_PILL}>
              <Icon name="disc" size={16} /> Album page
            </PressableLink>
          ) : undefined
        }
      />
      <div className={cn('flex flex-col gap-6 transition-opacity duration-150', refreshing && 'opacity-60')} aria-busy={refreshing}>
        <div className="grid grid-cols-2 gap-2.5 px-4 sm:grid-cols-3 lg:px-0">
          <StatCard value={totals.streams.toLocaleString()} label="Streams" />
          <StatCard value={<>{minutes(totals.seconds).toLocaleString()}<Unit>min</Unit></>} label="Minutes" sub={formatListening(totals.seconds)} />
          <StatCard value={totals.tracks.toLocaleString()} label="Tracks played" />
        </div>
        {totals.streams === 0 ? (
          <EmptyState icon="clock" title="No plays in this range" description="Pick a longer range to see your history with this album." />
        ) : (
          <>
            <div className="px-4 lg:px-0">
              <TimelineChart timeline={data.timeline} title="Album over time" />
            </div>
            <DrillSection title="Your top tracks" params={params}>
              <RankedTrackList items={data.tracks} sort={params.sort} context={context} />
            </DrillSection>
          </>
        )}
      </div>
    </div>
  );
}
