import { Artwork } from '../../ui/Artwork';
import { Skeleton, SkeletonTrackRow } from '../../ui/Skeleton';

/** Header + rows shaped like the loaded page, with a calm status line: resolving can take ~10 s. */
export function UnofficialSkeleton({ layoutId, artworkUrl }: { layoutId?: string; artworkUrl?: string }) {
  return (
    <div aria-busy="true" aria-label="Loading">
      <div className="flex flex-col items-center gap-3 px-6 pt-[calc(var(--safe-top)+64px)] pb-6 lg:flex-row lg:items-end lg:gap-8 lg:px-8 lg:pt-12">
        <Artwork src={artworkUrl} layoutId={layoutId} shape="lg" className="w-[min(62vw,260px)] lg:w-56" />
        <div className="flex w-full flex-col items-center gap-3 lg:items-start">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-7 w-3/5 max-w-sm" />
          <Skeleton className="h-4 w-2/5 max-w-xs" />
          <p role="status" className="mt-3 text-caption text-fg-2">
            Finding this tape on YouTube…
          </p>
        </div>
      </div>
      <div className="py-2">
        {Array.from({ length: 8 }, (_, i) => (
          <SkeletonTrackRow key={i} />
        ))}
      </div>
    </div>
  );
}
