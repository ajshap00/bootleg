import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useNavigate } from 'react-router';
import { useLikes } from '../../api/queries';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { cn } from '../../ui/cn';
import { COLLECTION_COVER, COLLECTION_HEADER, COLLECTION_TITLE, LIST_PAD, TOOLBAR_PAD } from '../../ui/collectionLayout';
import { Button } from '../../ui/Button';
import { CollapsingHeader } from '../../ui/CollapsingHeader';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { IconButton } from '../../ui/IconButton';
import { Skeleton, SkeletonTrackRow } from '../../ui/Skeleton';
import { TrackFilter, TrackList, matchesTrack, queryWords, useTrackColumns } from '../tracks';
import { SortButton } from '../sort/SortButton';
import { sortItems, useSort } from '../sort/sort';
import type { SortKey } from '../sort/sort';
import { LikedArt } from './LikedArt';
import { pluralSongs } from './format';

/** Header wash follows the heart gradient's purple, not the app accent. */
const LIKED_TINT = { '--accent-rgb': '150 77 255' } as CSSProperties;

const SORT_KEYS: readonly SortKey[] = ['title', 'artist', 'album', 'duration'];

const CONTEXT: PlaybackContext = { kind: 'liked', label: 'Liked Songs', route: '/library/liked' };

/** /library/liked */
export function LikedSongsPage() {
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const columns = useTrackColumns(true);
  const q = useLikes();
  const [sort, setSort] = useSort('liked');
  const data = q.data;
  // Display order only; the server's order is the custom order.
  const tracks = useMemo(() => data && sortItems(data, sort, (t) => t), [data, sort]);
  const [filterOpen, setFilterOpen] = useState(false);
  const [query, setQuery] = useState('');
  const words = useMemo(() => queryWords(query), [query]);
  const shown = useMemo(() => (tracks && words.length > 0 ? tracks.filter((t) => matchesTrack(t, words)) : null), [tracks, words]);
  const empty = !!tracks && tracks.length === 0;
  const subtitle = tracks ? pluralSongs(tracks.length) : undefined;

  const playAll = () => tracks && usePlayerStore.getState().play(tracks.slice(), 0, CONTEXT);
  const shuffleAll = () => {
    if (!tracks?.length) return;
    const s = usePlayerStore.getState();
    s.setShuffle(true);
    s.play(tracks.slice(), Math.floor(Math.random() * tracks.length), CONTEXT);
  };

  const actions = empty ? null : (
    <div className="mt-4 flex items-center justify-center gap-3 lg:flex-wrap lg:justify-start">
      <Button variant="primary" size="lg" icon="play" onClick={playAll} disabled={!tracks?.length}>
        Play
      </Button>
      <IconButton icon="shuffle" label="Shuffle" variant="filled" className="size-12" onClick={shuffleAll} disabled={!tracks?.length} />
    </div>
  );

  const body = q.isError ? (
    <ErrorState error={q.error} onRetry={() => void q.refetch()} />
  ) : !tracks ? (
    <div aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => (
        <SkeletonTrackRow key={i} />
      ))}
    </div>
  ) : empty ? (
    <EmptyState
      icon="heart"
      title="No liked songs yet"
      description="Tap the heart on any song to keep it here. Search for something you love."
      action={<Button variant="primary" icon="search" onClick={() => void navigate('/search')}>Find music</Button>}
    />
  ) : (
    <>
      <div className={cn('flex items-center justify-end gap-2', TOOLBAR_PAD)}>
        <TrackFilter
          open={filterOpen}
          query={query}
          shown={shown?.length ?? tracks.length}
          total={tracks.length}
          noun="Liked Songs"
          onOpenChange={setFilterOpen}
          onQueryChange={setQuery}
        />
        <SortButton sort={sort} onChange={setSort} keys={SORT_KEYS} compact={filterOpen} />
      </div>
      {shown && shown.length === 0 ? (
        <EmptyState
          icon="search"
          title="Not in Liked Songs"
          description={`Nothing matches “${query.trim()}”.`}
          action={
            <Button variant="accent" icon="search" onClick={() => void navigate(`/search?q=${encodeURIComponent(query.trim())}`)}>
              Search all of BOOTLEG
            </Button>
          }
        />
      ) : (
        <TrackList tracks={shown ?? tracks} playTracks={tracks} context={CONTEXT} columns={columns} className={columns ? LIST_PAD : undefined} />
      )}
    </>
  );

  if (desktop) {
    return (
      <div className="pb-8" style={LIKED_TINT}>
        <header
          className={COLLECTION_HEADER}
          style={{ background: 'linear-gradient(to bottom, rgb(var(--accent-rgb) / 0.38), transparent)' }}
        >
          <LikedArt className={cn(COLLECTION_COVER, 'rounded-lg')} iconSize={72} />
          <div className="min-w-0 flex-1">
            <p className="text-caption font-semibold uppercase text-fg-2">Playlist</p>
            <h1 className={cn(COLLECTION_TITLE, 'mt-1 font-extrabold text-fg')}>Liked Songs</h1>
            <div className="mt-1 text-body text-fg-2">{subtitle ?? <Skeleton className="h-4 w-20" />}</div>
            {actions}
          </div>
        </header>
        {body}
      </div>
    );
  }

  return (
    <div className="pb-8" style={LIKED_TINT}>
      <CollapsingHeader
        title="Liked Songs"
        subtitle={subtitle}
        onBack={() => void navigate(-1)}
        artwork={<LikedArt className="rounded-md" iconSize={64} />}
      >
        {actions}
      </CollapsingHeader>
      {body}
    </div>
  );
}
