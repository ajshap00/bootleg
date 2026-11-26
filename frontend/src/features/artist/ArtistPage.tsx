import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useParams } from "react-router";
import { pendingKey, qk, useArtist, useArtistUnofficial, useArtistUnreleased, useArtistYoutube } from "../../api/queries";
import { pendingRetryDelay, pendingRun } from "../../api/pending";
import { SkeletonTrackRow, Skeleton } from "../../ui/Skeleton";
import { playOrToggle } from "../../player/playSource";
import type { PlaybackContext } from "../../player/store";
import { ErrorState } from "../../ui/ErrorState";
import { AlbumCard, ArtistCard, ReleaseShelf, Shelf, ShelfSkeleton } from "../cards";
import { ArtistHero } from "./ArtistHero";
import { ArtistSkeleton } from "./ArtistSkeleton";
import { About, FromYouTube, TopSongs, UnofficialShelf } from "./ArtistSections";
import { useRecordVisit } from "../home/visits";
import { useDocumentTitle } from "../../ui/useDocumentTitle";

/** /artist/:id */
export function ArtistPage() {
  const { id } = useParams<{ id: string }>();
  const q = useArtist(id);
  // A Spotify artist from search (`spotify:<id>`): the server answers with the YT artist page of
  // that name, and the route moves to its YT id. The YT-only sections wait for that id.
  const fromSpotify = !!id?.startsWith("spotify:");
  const pageId = fromSpotify ? undefined : id;
  const unofficial = useArtistUnofficial(pageId);
  const unreleasedQ = useArtistUnreleased(pageId);
  const youtubeQ = useArtistYoutube(pageId);
  const unreleased = unreleasedQ.data?.tracks ?? [];
  const releases = unofficial.data?.releases ?? [];
  // A shelf still loading (first answer, or the server says it is still searching / retrying)
  // keeps its skeleton; "nothing" only once the server says the result is complete.
  const qc = useQueryClient();
  const answers = (key: readonly unknown[]) => pendingRun(pendingKey(key));
  const unreleasedLoading = shelfLoading(unreleasedQ, unreleased.length, answers(qk.artistUnreleased(pageId ?? "")));
  const unofficialLoading = shelfLoading(unofficial, releases.length, answers(qk.artistUnofficial(pageId ?? "")));
  const revealUnreleased = useRevealAfter(unreleasedLoading);
  const revealUnofficial = useRevealAfter(unofficialLoading);
  const navigate = useNavigate();
  // What the tapped card or row already knew: the header paints before the page arrives.
  const linkState = useLocation().state as { art?: string; name?: string } | null;
  const art = linkState?.art;
  const resolved = fromSpotify && !q.isPlaceholderData ? q.data : undefined;
  useDocumentTitle(q.isPlaceholderData || fromSpotify ? undefined : q.data?.name);
  useEffect(() => {
    if (!resolved || resolved.browseId === id) return;
    qc.setQueryData(qk.artist(resolved.browseId), resolved);
    void navigate(`/artist/${encodeURIComponent(resolved.browseId)}`, { replace: true, state: linkState });
  }, [resolved, id, linkState, navigate, qc]);
  useRecordVisit(pageId && q.data && !q.isPlaceholderData ? { kind: "artist", id: pageId, title: q.data.name, artworkUrl: q.data.artworkUrl } : null);

  if (q.isError)
    return (
      <div className="flex flex-col items-center pt-[calc(var(--safe-top)+8px)]">
        <ErrorState kind="artist" error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  // keepPreviousData would otherwise show the previous artist under a new id.
  if (!q.data || q.isPlaceholderData || fromSpotify)
    return <ArtistSkeleton browseId={id} artworkUrl={art} name={linkState?.name} />;

  const artist = q.data;
  const route = `/artist/${id ?? ""}`;
  const context: PlaybackContext = {
    kind: "artist",
    label: artist.name,
    route,
  };
  const unreleasedIds = new Set(unreleased.map((t) => t.videoId));
  // A plain channel's uploads come with the page; an artist's search loads on its own.
  const fromYoutube = (artist.fromYoutube.length > 0 ? artist.fromYoutube : (youtubeQ.data ?? [])).filter(
    (t) => !unreleasedIds.has(t.videoId),
  );
  const play = () => playOrToggle(artist.topSongs.slice(), 0, context);

  return (
    <div className="flex flex-col gap-6 pb-8">
      <ArtistHero artist={artist} context={context} onPlay={play} />
      {artist.topSongs.length > 0 && (
        <TopSongs tracks={artist.topSongs} context={context} />
      )}
      {unreleasedLoading && (
        <div className="flex flex-col gap-1" aria-busy="true" aria-label="Loading unreleased songs">
          <div className="flex min-h-11 items-end px-4 lg:px-8">
            <Skeleton className="h-5 w-36" />
          </div>
          <div className="px-1 lg:px-5">
            {[0, 1, 2, 3, 4].map((i) => (
              <SkeletonTrackRow key={i} />
            ))}
          </div>
          {/* The shelf's "Show more" row, so the shelf lands at the skeleton's height. */}
          <div className="mx-4 mt-1 flex min-h-11 items-center lg:mx-8">
            <Skeleton className="h-3.5 w-24" />
          </div>
        </div>
      )}
      {!unreleasedLoading && unreleased.length > 0 && (
        <div className={revealUnreleased ? "shelf-reveal" : undefined}>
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
        </div>
      )}
      {artist.albums.length > 0 && (
        <ReleaseShelf
          title="Albums"
          storageKey={`${id}:albums`}
          items={artist.albums}
          renderItem={(a) => <AlbumCard key={a.browseId} album={a} />}
        />
      )}
      {artist.singles.length > 0 && (
        <ReleaseShelf
          title="Singles & EPs"
          storageKey={`${id}:singles`}
          items={artist.singles}
          renderItem={(a) => <AlbumCard key={a.browseId} album={a} />}
        />
      )}
      {unofficialLoading ? (
        <ShelfSkeleton count={6} />
      ) : (
        releases.length > 0 && (
          <div className={revealUnofficial ? "shelf-reveal" : undefined}>
            <UnofficialShelf releases={releases} storageKey={`${id}:unofficial`} />
          </div>
        )
      )}
      {artist.customAlbums && artist.customAlbums.length > 0 && (
        <ReleaseShelf
          title="Custom albums"
          storageKey={`${id}:custom`}
          items={artist.customAlbums}
          renderItem={(a) => <AlbumCard key={a.browseId} album={a} />}
        />
      )}
      {fromYoutube.length > 0 && (
        <FromYouTube
          tracks={fromYoutube}
          artistName={artist.name}
          route={route}
        />
      )}
      {artist.related && artist.related.length > 0 && (
        <Shelf title="Similar artists" gutter="px-4 lg:px-8">
          {artist.related.map((a) => (
            <ArtistCard key={a.browseId} artist={a} />
          ))}
        </Shelf>
      )}
      {artist.description && (
        <About text={artist.description} name={artist.name} />
      )}
    </div>
  );
}

interface ShelfQuery {
  isPending: boolean;
  isError: boolean;
  data?: { degraded?: boolean };
}

/**
 * Skeleton while the first answer is on its way, and while the server says the shelf is still
 * loading and nothing has arrived yet (the query keeps asking, see `pendingRetryDelay`). Partial
 * results show at once; later ones join them in place.
 */
function shelfLoading(q: ShelfQuery, shown: number, answers: number): boolean {
  if (q.isPending) return !q.isError;
  return shown === 0 && pendingRetryDelay(q.data?.degraded, answers) !== false;
}

/** True once `loading` was seen: a shelf that arrives after its skeleton fades in, a cached one does not. */
function useRevealAfter(loading: boolean): boolean {
  const [seen, setSeen] = useState(loading);
  if (loading && !seen) setSeen(true);
  return seen;
}
