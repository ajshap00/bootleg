import { Artwork } from "../../ui/Artwork";
import { Skeleton, SkeletonTrackRow } from "../../ui/Skeleton";
import { ShelfSkeleton } from "../cards";

/** `name`/`artworkUrl`: what the tapped card or row already knew, shown before the page arrives. */
export function ArtistSkeleton({ browseId, artworkUrl, name }: { browseId?: string; artworkUrl?: string; name?: string }) {
  return (
    <div aria-busy="true" aria-label="Loading">
      <div className="relative h-[min(44vh,420px)] min-h-72 bg-surface-high">
        <div className="absolute inset-x-0 bottom-0 flex flex-col gap-3 px-4 pb-5 lg:px-8">
          {browseId ? (
            <Artwork
              src={artworkUrl}
              alt=""
              shape="full"
              className="size-24 lg:size-40"
            />
          ) : (
            <Skeleton className="size-24 rounded-full lg:size-40" />
          )}
          {name ? (
            <h1 className="text-display font-extrabold text-balance text-fg lg:text-[48px] lg:leading-[52px]">{name}</h1>
          ) : (
            <Skeleton className="h-9 w-2/3 max-w-md" />
          )}
          <Skeleton className="h-4 w-32" />
          <div className="mt-2 flex gap-3">
            <Skeleton className="h-12 w-28 rounded-full" />
            <Skeleton className="size-12 rounded-full" />
          </div>
        </div>
      </div>
      <div className="px-4 pt-6 pb-2 lg:px-8">
        <Skeleton className="h-5 w-32" />
      </div>
      {Array.from({ length: 5 }, (_, i) => (
        <SkeletonTrackRow key={i} />
      ))}
      <div className="mt-6">
        <ShelfSkeleton count={6} />
      </div>
    </div>
  );
}
