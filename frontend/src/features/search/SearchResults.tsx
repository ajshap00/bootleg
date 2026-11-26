import { useNavigate } from 'react-router';
import type { AlbumSummary, ArtistSummary, Track, YtPlaylistSummary } from '../../api/types';
import { AlbumCard, ArtistCard, PlaylistCard, Shelf, ShelfSkeleton } from '../cards';
import { TrackRow } from '../tracks/TrackRow';
import { entityOf } from './topResultView';
import type { RecentEntity } from './recentStore';
import { usePlayerStore } from '../../player/store';
import { usePrepareFirst } from '../../player/usePrepareFirst';
import type { PlaybackContext } from '../../player/store';
import { IconButton } from '../../ui/IconButton';
import { Pressable } from '../../ui/Pressable';
import { Skeleton, SkeletonTrackRow } from '../../ui/Skeleton';
import { originSource, sameSong } from './rank';
import type { Hit } from './rank';
import { SourceIcon } from './SourceIcon';
import { TopResultCard, TopResultSkeleton } from './TopResultCard';
import type { Chip, UnifiedResults } from './useUnifiedResults';

const COLLAPSED = 5;
const LONG_VIDEO_SECONDS = 20 * 60;

const isMixtapeLike = (t: Track) => t.duration > LONG_VIDEO_SECONDS || t.labels.includes('mixtape');
const isAlbum = (x: YtPlaylistSummary | AlbumSummary): x is AlbumSummary => 'browseId' in x;

function Heading({ children, aside }: { children: string; aside?: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-end justify-between gap-3 pb-1">
      <h2 className="text-heading font-bold text-fg">{children}</h2>
      {aside}
    </div>
  );
}

/** Subtle note while SoundCloud / YouTube are still coming in. Sits in a heading row, so it never shifts layout. */
function MoreLoading({ show }: { show: boolean }) {
  return (
    <span
      role="status"
      className={`flex items-center gap-1.5 pb-1 text-caption text-fg-3 transition-opacity duration-300 ${show ? 'opacity-100' : 'opacity-0'}`}
    >
      {show && (
        <>
          <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-accent" />
          More results loading…
        </>
      )}
    </span>
  );
}

/**
 * Song rows from any source with a source mark, keyed by track id so rows keep their DOM when
 * late results slot in. Long uploads get an "open as mixtape" button.
 */
function SongRows({ hits, context, onInteract }: { hits: readonly Hit[]; context: PlaybackContext; onInteract: (entity?: RecentEntity) => void }) {
  const navigate = useNavigate();
  return (
    <div className="-mx-3">
      {hits.map((h, i) => (
        <div key={h.key} data-row={h.key} className="flex items-center">
          <div className="min-w-0 flex-1">
            <TrackRow
              track={h.track}
              onPlay={() => {
                onInteract(entityOf({ type: 'track', track: h.track }));
                usePlayerStore.getState().play(hits.map((x) => x.track), i, context);
              }}
              trailing={<SourceIcon source={originSource(h.origin)} className="shrink-0 text-fg-3" />}
            />
          </div>
          {h.origin !== 'ytm-song' && isMixtapeLike(h.track) && (
            <IconButton
              icon="library"
              label={`Open ${h.track.title} as mixtape`}
              variant="filled"
              iconSize={18}
              onClick={() => {
                onInteract();
                void navigate(`/mixtape/${h.track.parentVideoId ?? h.track.videoId}`);
              }}
              className="mr-1 shrink-0"
            />
          )}
        </div>
      ))}
    </div>
  );
}

function PendingRows({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <div aria-hidden="true" className="-mx-3">
      {Array.from({ length: 3 }, (_, i) => <SkeletonTrackRow key={i} />)}
    </div>
  );
}

function ShelfRow({ title, onInteract, children }: { title: string; onInteract: (entity?: RecentEntity) => void; children: React.ReactNode[] }) {
  if (children.length === 0) return null;
  return (
    <div className="-mx-4 lg:-mx-8" onClickCapture={() => onInteract()}>
      <Shelf title={title} gutter="px-4 lg:px-8">{children}</Shelf>
    </div>
  );
}

function Grid({ title, onInteract, children }: { title: string; onInteract: (entity?: RecentEntity) => void; children: React.ReactNode[] }) {
  return (
    <section aria-label={title} onClickCapture={() => onInteract()}>
      <h2 className="sr-only">{title}</h2>
      <div className="grid grid-cols-2 gap-x-3 gap-y-5 pt-2 sm:grid-cols-3 lg:grid-cols-5 lg:gap-x-4">{children}</div>
    </section>
  );
}

/** Wraps a card so tapping it remembers that result for the recent-search row. */
function Remember({ entity, onInteract, children }: { entity: RecentEntity; onInteract: (e?: RecentEntity) => void; children: React.ReactNode }) {
  return <div className="min-w-0" onClickCapture={() => onInteract(entity)}>{children}</div>;
}

const artistCard = (a: ArtistSummary, on: (e?: RecentEntity) => void) => (
  <Remember key={a.browseId} entity={entityOf({ type: 'artist', artist: a })} onInteract={on}><ArtistCard artist={a} /></Remember>
);
const albumCard = (a: AlbumSummary, on: (e?: RecentEntity) => void) => (
  <Remember key={a.browseId} entity={entityOf({ type: 'album', album: a })} onInteract={on}><AlbumCard album={a} /></Remember>
);
const playlistCard = (p: YtPlaylistSummary, on: (e?: RecentEntity) => void) => (
  <Remember key={p.playlistId} entity={entityOf({ type: 'playlist', playlist: p })} onInteract={on}><PlaylistCard playlist={p} /></Remember>
);
const setCard = (on: (e?: RecentEntity) => void) => (s: YtPlaylistSummary | AlbumSummary) =>
  isAlbum(s) ? albumCard(s, on) : playlistCard(s, on);

/**
 * Search results for one filter chip. "All": top result, the first songs, then shelves. Every other
 * chip: that full list. Shelves bleed to the page edge, so the parent adds no horizontal padding.
 */
export function SearchResultsView({
  results: r,
  chip,
  onChip,
  onInteract,
}: {
  results: UnifiedResults;
  chip: Chip;
  onChip: (c: Chip) => void;
  onInteract: (entity?: RecentEntity) => void;
}) {
  const context: PlaybackContext = { kind: 'search', label: `Search: ${r.query}`, route: `/search?q=${encodeURIComponent(r.query)}` };
  const songTracks = r.songs.map((h) => h.track);
  // Warm the songs this view shows, top result first.
  const topTrack = r.top?.kind === 'song' ? r.top.hit.track : r.top?.top.type === 'track' ? r.top.top.track : null;
  const shownSongs =
    chip === 'all' ? [...(topTrack ? [topTrack] : []), ...songTracks]
    : chip === 'songs' ? songTracks
    : chip === 'soundcloud' ? r.scTracks.map((h) => h.track)
    : chip === 'youtube' ? r.youtube.map((h) => h.track)
    : [];
  usePrepareFirst(shownSongs.map((t) => t.videoId));

  switch (chip) {
    case 'songs':
      return (
        <section aria-label="Songs" className="pb-6">
          <Heading aside={<MoreLoading show={r.loadingMore} />}>Songs</Heading>
          <SongRows hits={r.songs} context={context} onInteract={onInteract} />
          <PendingRows show={r.loadingMore && r.songs.length < COLLAPSED} />
        </section>
      );
    case 'soundcloud':
      return (
        <div className="flex flex-col gap-6 pb-6">
          <ShelfRow title="Sets" onInteract={onInteract}>
            {r.scSets.map((p) => <PlaylistCard key={p.playlistId} playlist={p} />)}
          </ShelfRow>
          {(r.scTracks.length > 0 || r.scPending) && (
            <section aria-label="SoundCloud tracks">
              <Heading>Tracks</Heading>
              <SongRows hits={r.scTracks} context={context} onInteract={onInteract} />
              <PendingRows show={r.scPending} />
            </section>
          )}
        </div>
      );
    case 'youtube':
      return (
        <section aria-label="YouTube" className="pb-6">
          <Heading aside={<MoreLoading show={r.ytPending} />}>Videos</Heading>
          <SongRows hits={r.youtube} context={context} onInteract={onInteract} />
          <PendingRows show={r.ytPending} />
        </section>
      );
    case 'artists':
      return <Grid title="Artists" onInteract={onInteract}>{r.artists.map((a) => artistCard(a, onInteract))}</Grid>;
    case 'albums':
      return <Grid title="Albums" onInteract={onInteract}>{r.albums.map((a) => albumCard(a, onInteract))}</Grid>;
    case 'sets':
      return <Grid title="Sets and mixtapes" onInteract={onInteract}>{r.sets.map(setCard(onInteract))}</Grid>;
    case 'playlists':
      return <Grid title="Playlists" onInteract={onInteract}>{r.playlists.map((p) => playlistCard(p, onInteract))}</Grid>;
    case 'all': {
      // The top card already plays its song; the short list starts after it.
      const topKey = r.top?.kind === 'song' ? r.top.hit.key : null;
      // The top card already shows its item; keep it out of the shelves.
      const t = r.top?.kind === 'result' ? r.top.top : null;
      // A catalog top song also drops its other copies (a Spotify card and an itunes: library row are one song).
      const topSong = t?.type === 'track' ? t.track : null;
      const first = r.songs.filter((h) => h.key !== topKey && !(topSong && sameSong(h.track, topSong))).slice(0, COLLAPSED);
      const artists = r.artists.filter((a) => !(t?.type === 'artist' && t.artist.browseId === a.browseId));
      const albums = r.albums.filter((a) => !(t?.type === 'album' && t.album.browseId === a.browseId));
      const sets = r.sets.filter((x) =>
        isAlbum(x) ? !(t?.type === 'album' && t.album.browseId === x.browseId) : !(t?.type === 'playlist' && t.playlist.playlistId === x.playlistId),
      );
      const playlists = r.playlists.filter((p) => !(t?.type === 'playlist' && t.playlist.playlistId === p.playlistId));
      return (
        <div className="flex flex-col gap-6 pb-6">
          {r.top && <TopResultCard pick={r.top} queue={songTracks} context={context} onInteract={onInteract} />}
          {(first.length > 0 || r.loadingMore) && (
            <section aria-label="Songs">
              <Heading aside={<MoreLoading show={r.loadingMore} />}>Songs</Heading>
              <SongRows hits={first} context={context} onInteract={onInteract} />
              <PendingRows show={r.loadingMore && first.length < COLLAPSED} />
              {r.songs.length > first.length && (
                <Pressable
                  onClick={() => onChip('songs')}
                  className="mt-1 inline-flex min-h-11 items-center rounded-sm text-caption font-semibold text-fg-2 hover:text-fg"
                >
                  Show all {r.songs.length}
                </Pressable>
              )}
            </section>
          )}
          <ShelfRow title="Artists" onInteract={onInteract}>{artists.map((a) => artistCard(a, onInteract))}</ShelfRow>
          <ShelfRow title="Albums" onInteract={onInteract}>{albums.map((a) => albumCard(a, onInteract))}</ShelfRow>
          <ShelfRow title="Sets and mixtapes" onInteract={onInteract}>{sets.map(setCard(onInteract))}</ShelfRow>
          <ShelfRow title="Playlists" onInteract={onInteract}>{playlists.map((p) => playlistCard(p, onInteract))}</ShelfRow>
        </div>
      );
    }
  }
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
