import { Skeleton, SkeletonTrackRow } from '../../ui/Skeleton';

/** Matches the page header (mobile: centered cover, desktop: cover beside title) so nothing shifts on load. */
export function PlaylistSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading playlist">
      <div className="flex flex-col items-center gap-5 px-6 pt-[calc(64px+var(--safe-top))] pb-6 lg:flex-row lg:items-end lg:gap-8 lg:px-8 lg:pt-12 lg:pb-8">
        <Skeleton className="aspect-square w-[min(62vw,260px)] rounded-lg lg:w-56 xl:w-64" />
        <div className="flex w-full flex-col items-center gap-3 lg:items-start">
          <Skeleton className="h-7 w-2/3 lg:h-9 lg:w-1/2" />
          <Skeleton className="h-4 w-1/3" />
          <div className="mt-2 flex gap-3">
            <Skeleton className="h-12 w-28 rounded-full" />
            <Skeleton className="size-12 rounded-full" />
            <Skeleton className="size-12 rounded-full" />
          </div>
        </div>
      </div>
      {Array.from({ length: 8 }, (_, i) => (
        <SkeletonTrackRow key={i} />
      ))}
    </div>
  );
}
