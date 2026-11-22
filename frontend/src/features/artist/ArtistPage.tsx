import { useParams } from "react-router";
import { useArtist } from "../../api/queries";
import { usePlayerStore } from "../../player/store";
import type { PlaybackContext } from "../../player/store";
import { ErrorState } from "../../ui/ErrorState";
import { AlbumCard, Shelf } from "../cards";
import { ArtistHero } from "./ArtistHero";
import { ArtistSkeleton } from "./ArtistSkeleton";
import { About, FromYouTube, TopSongs } from "./ArtistSections";

/** /artist/:id */
export function ArtistPage() {
  const { id } = useParams<{ id: string }>();
  const q = useArtist(id);

  if (q.isError)
    return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  // keepPreviousData would otherwise show the previous artist under a new id.
  if (!q.data || q.isPlaceholderData) return <ArtistSkeleton browseId={id} />;

  const artist = q.data;
  const route = `/artist/${id ?? ""}`;
  const context: PlaybackContext = {
    kind: "artist",
    label: artist.name,
    route,
  };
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
      {artist.albums.length > 0 && (
        <Shelf title="Albums">
          {artist.albums.map((a) => (
            <AlbumCard key={a.browseId} album={a} />
          ))}
        </Shelf>
      )}
      {artist.singles.length > 0 && (
        <Shelf title="Singles & EPs">
          {artist.singles.map((a) => (
            <AlbumCard key={a.browseId} album={a} />
          ))}
        </Shelf>
      )}
      {artist.fromYoutube.length > 0 && (
        <FromYouTube
          tracks={artist.fromYoutube}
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
