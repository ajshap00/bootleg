import { useLocation, useNavigate, useParams } from "react-router";
import { Button } from "../../ui/Button";
import { useArtist, useArtistUnofficial, useArtistUnreleased } from "../../api/queries";
import { Skeleton } from "../../ui/Skeleton";
import { usePlayerStore } from "../../player/store";
import type { PlaybackContext } from "../../player/store";
import { ErrorState } from "../../ui/ErrorState";
import { AlbumCard, Shelf, ShelfSkeleton } from "../cards";
import { ArtistHero } from "./ArtistHero";
import { ArtistSkeleton } from "./ArtistSkeleton";
import { About, FromYouTube, TopSongs, UnofficialShelf } from "./ArtistSections";
import { useRecordVisit } from "../home/visits";

/** /artist/:id */
export function ArtistPage() {
  const { id } = useParams<{ id: string }>();
  const q = useArtist(id);
  const unofficial = useArtistUnofficial(id);
  const unreleasedQ = useArtistUnreleased(id);
  const unreleased = unreleasedQ.data?.tracks ?? [];
  const navigate = useNavigate();
  const art = (useLocation().state as { art?: string } | null)?.art;
  useRecordVisit(id && q.data && !q.isPlaceholderData ? { kind: "artist", id, title: q.data.name, artworkUrl: q.data.artworkUrl } : null);

  if (q.isError)
    return (
      <div className="flex flex-col items-center pt-[calc(var(--safe-top)+8px)]">
        <ErrorState
          title="Couldn't load this artist"
          message="Check your connection and try again."
          onRetry={() => void q.refetch()}
        />
        <Button variant="secondary" onClick={() => void navigate(-1)}>
          Go back
        </Button>
      </div>
    );
  // keepPreviousData would otherwise show the previous artist under a new id.
  if (!q.data || q.isPlaceholderData) return <ArtistSkeleton browseId={id} artworkUrl={art} />;

  const artist = q.data;
  const route = `/artist/${id ?? ""}`;
  const context: PlaybackContext = {
    kind: "artist",
    label: artist.name,
    route,
  };
  const unreleasedIds = new Set(unreleased.map((t) => t.videoId));
  const fromYoutube = artist.fromYoutube.filter(
    (t) => !unreleasedIds.has(t.videoId),
  );
  const play = () =>
    usePlayerStore.getState().play(artist.topSongs.slice(), 0, context);
  const shuffle = () => {
    const s = usePlayerStore.getState();
    s.setShuffle(true);
    s.play(
      artist.topSongs.slice(),
      Math.floor(Math.random() * artist.topSongs.length),
      context,
    );
  };

  return (
    <div className="flex flex-col gap-6 pb-8">
      <ArtistHero artist={artist} onPlay={play} onShuffle={shuffle} />
      {artist.topSongs.length > 0 && (
        <TopSongs tracks={artist.topSongs} context={context} />
      )}
      {unreleasedQ.isPending && (
        <div className="flex flex-col gap-3 px-4 lg:px-8" aria-busy="true" aria-label="Loading unreleased songs">
          <Skeleton className="h-7 w-40" />
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      )}
      {unreleased.length > 0 && (
        <TopSongs
          tracks={unreleased}
          context={{
            kind: "artist",
            label: `${artist.name} · Unreleased`,
            route,
          }}
          title="Unreleased"
          showViews
        />
      )}
      {artist.albums.length > 0 && (
        <Shelf title="Albums" gutter="px-4 lg:px-8">
          {artist.albums.map((a) => (
            <AlbumCard key={a.browseId} album={a} />
          ))}
        </Shelf>
      )}
      {artist.singles.length > 0 && (
        <Shelf title="Singles & EPs" gutter="px-4 lg:px-8">
          {artist.singles.map((a) => (
            <AlbumCard key={a.browseId} album={a} />
          ))}
        </Shelf>
      )}
      {unofficial.isPending ? (
        <ShelfSkeleton count={6} />
      ) : (
        unofficial.data &&
        unofficial.data.length > 0 && (
          <UnofficialShelf releases={unofficial.data} />
        )
      )}
      {fromYoutube.length > 0 && (
        <FromYouTube
          tracks={fromYoutube}
          artistName={artist.name}
          route={route}
        />
      )}
      {artist.description && (
        <About text={artist.description} name={artist.name} />
      )}
    </div>
  );
}
