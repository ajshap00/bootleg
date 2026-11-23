import { useState } from 'react';
import { useNavigate } from 'react-router';
import type { SearchResults as Results, SoundCloudResults, Track } from '../../api/types';
import { AlbumCard, ArtistCard, PlaylistCard, Shelf, ShelfSkeleton } from '../cards';
import { TrackList } from '../tracks/TrackList';
import { TrackRow } from '../tracks/TrackRow';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { IconButton } from '../../ui/IconButton';
import { Pressable } from '../../ui/Pressable';
import { Skeleton, SkeletonTrackRow } from '../../ui/Skeleton';
import { TopResultCard, TopResultSkeleton } from './TopResultCard';

const COLLAPSED = 5;
const LONG_VIDEO_SECONDS = 20 * 60;

const isMixtapeLike = (t: Track) => t.duration > LONG_VIDEO_SECONDS || t.labels.includes('mixtape');

function Heading({ children }: { children: string }) {
  return <h2 className="flex min-h-11 items-end pb-1 text-heading font-bold text-fg">{children}</h2>;
}

function SongRows({ tracks, context, onInteract }: { tracks: Track[]; context: PlaybackContext; onInteract: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const more = tracks.length > COLLAPSED;
  const play = (i: number) => {
    onInteract();
    usePlayerStore.getState().play(tracks.slice(), i, context);
  };
  return (
    <section aria-label="Songs">
      <Heading>Songs</Heading>
      <div className="-mx-3">
        {expanded ? (
          <TrackList tracks={tracks} context={context} />
        ) : (
          tracks.slice(0, COLLAPSED).map((t, i) => <TrackRow key={`${t.id}:${i}`} track={t} onPlay={() => play(i)} />)
        )}
      </div>
      {more && (
        <Pressable
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          className="mt-1 inline-flex min-h-11 items-center rounded-sm text-caption font-semibold text-fg-2 hover:text-fg"
        >
          {expanded ? 'Show less' : `Show all ${tracks.length}`}
        </Pressable>
      )}
    </section>
  );
}

/** Upload rows (plain YouTube or SoundCloud) with an "open as mixtape" button on long ones. */
function UploadRows({
  title,
  tracks,
  pending,
  context,
  onInteract,
}: {
  title: string;
  tracks: Track[];
  pending: boolean;
  context: PlaybackContext;
  onInteract: () => void;
}) {
  const navigate = useNavigate();
  return (
    <section aria-label={title}>
      <Heading>{title}</Heading>
      <div className="-mx-3">
        {tracks.map((t, i) => (
          <div key={`${t.id}:${i}`} className="flex items-center">
            <div className="min-w-0 flex-1">
              <TrackRow
                track={t}
                onPlay={() => {
                  onInteract();
                  usePlayerStore.getState().play(tracks.slice(), i, context);
                }}
              />
            </div>
            {isMixtapeLike(t) && (
              <IconButton
                icon="library"
                label={`Open ${t.title} as mixtape`}
                variant="filled"
                iconSize={18}
                onClick={() => {
                  onInteract();
                  void navigate(`/mixtape/${t.parentVideoId ?? t.videoId}`);
                }}
                className="mr-1 shrink-0"
              />
            )}
          </div>
        ))}
        {pending && (
          <div aria-hidden="true">
            {Array.from({ length: 3 }, (_, i) => <SkeletonTrackRow key={i} />)}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Grouped search results. Shelves bleed to the page edge, so the parent adds no horizontal padding to them.
 * `extraYoutube` (plain-YouTube results, loaded after `data`) is appended to the YouTube section,
 * minus videos already shown; `youtubePending` shows skeleton rows there meanwhile. `soundcloud`
 * (also loaded after `data`) renders above the YouTube section: sets as a shelf, then uploads.
 */
export function SearchResultsView({
  data,
  query,
  extraYoutube,
  youtubePending = false,
  soundcloud,
  soundcloudPending = false,
  onInteract,
}: {
  data: Results;
  query: string;
  extraYoutube?: Track[];
  youtubePending?: boolean;
  soundcloud?: SoundCloudResults;
  soundcloudPending?: boolean;
  onInteract: () => void;
}) {
  const context: PlaybackContext = { kind: 'search', label: `Search: ${query}`, route: `/search?q=${encodeURIComponent(query)}` };
  const shownIds = new Set([...data.songs, ...data.youtube].map((t) => t.videoId));
  const youtube = [...data.youtube, ...(extraYoutube ?? []).filter((t) => !shownIds.has(t.videoId))];
  const scTracks = soundcloud?.tracks ?? [];
  const scSets = soundcloud?.sets ?? [];
  const nothing =
    !data.top && !data.songs.length && !data.albums.length && !data.artists.length && !data.playlists.length && !youtube.length &&
    !scTracks.length && !scSets.length;
  if (nothing && !youtubePending && !soundcloudPending) return null;

  // The top result already shows this item; keep it out of the shelves.
  const top = data.top;
  const albums = data.albums.filter((a) => !(top?.type === 'album' && top.album.browseId === a.browseId));
  const artists = data.artists.filter((a) => !(top?.type === 'artist' && top.artist.browseId === a.browseId));
  const playlists = data.playlists.filter((p) => !(top?.type === 'playlist' && top.playlist.playlistId === p.playlistId));

  return (
    <div className="flex flex-col gap-6 pb-6">
      {data.top && <TopResultCard top={data.top} context={context} onInteract={onInteract} />}
      {data.songs.length > 0 && <SongRows tracks={data.songs} context={context} onInteract={onInteract} />}
      {albums.length > 0 && (
        <div className="-mx-4 lg:-mx-8" onClickCapture={onInteract}>
          <Shelf title="Albums" gutter="px-4 lg:px-8">{albums.map((a) => <AlbumCard key={a.browseId} album={a} />)}</Shelf>
        </div>
      )}
      {artists.length > 0 && (
        <div className="-mx-4 lg:-mx-8" onClickCapture={onInteract}>
          <Shelf title="Artists" gutter="px-4 lg:px-8">{artists.map((a) => <ArtistCard key={a.browseId} artist={a} />)}</Shelf>
        </div>
      )}
      {playlists.length > 0 && (
        <div className="-mx-4 lg:-mx-8" onClickCapture={onInteract}>
          <Shelf title="Playlists" gutter="px-4 lg:px-8">{playlists.map((p) => <PlaylistCard key={p.playlistId} playlist={p} />)}</Shelf>
        </div>
      )}
      {scSets.length > 0 && (
        <div className="-mx-4 lg:-mx-8" onClickCapture={onInteract}>
          <Shelf title="SoundCloud sets" gutter="px-4 lg:px-8">{scSets.map((p) => <PlaylistCard key={p.playlistId} playlist={p} />)}</Shelf>
        </div>
      )}
      {(scTracks.length > 0 || soundcloudPending) && (
        <UploadRows title="SoundCloud" tracks={scTracks} pending={soundcloudPending} context={context} onInteract={onInteract} />
      )}
      {(youtube.length > 0 || youtubePending) && (
        <UploadRows title="From YouTube" tracks={youtube} pending={youtubePending} context={context} onInteract={onInteract} />
      )}
    </div>
  );
}

export function SearchResultsSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-hidden="true">
      <TopResultSkeleton />
      <div>
        <div className="flex min-h-11 items-end pb-1"><Skeleton className="h-5 w-20" /></div>
        <div className="-mx-3">
          {Array.from({ length: 5 }, (_, i) => <SkeletonTrackRow key={i} />)}
        </div>
      </div>
      <div className="-mx-4 lg:-mx-8"><ShelfSkeleton count={6} /></div>
      <div className="-mx-4 lg:-mx-8"><ShelfSkeleton count={6} round /></div>
    </div>
  );
}
