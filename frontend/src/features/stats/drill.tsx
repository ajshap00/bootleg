import type { ReactNode } from 'react';
import { isApiError } from '../../api/client';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { IconButton } from '../../ui/IconButton';
import { Skeleton } from '../../ui/Skeleton';
import { cn } from '../../ui/cn';
import { RangePicker, SortToggle } from './controls';
import { formatDate } from './format';
import { ListSkeleton } from './lists';
import { useBack } from './paths';
import type { StatsParams } from './range';

/** Drill-down header: artwork beside the title on desktop, stacked and centered on a phone. */
export function DrillHeader({
  eyebrow,
  title,
  meta,
  artwork,
  actions,
  params,
  firstPlayed,
  lastPlayed,
}: {
  firstPlayed?: string | null;
  lastPlayed?: string | null;
  eyebrow: string;
  title: string;
  meta?: ReactNode;
  artwork: ReactNode;
  actions?: ReactNode;
  params: StatsParams;
}) {
  const back = useBack(params.search);
  return (
    <header className="flex flex-col gap-5 pt-[calc(var(--safe-top)+4px)] pb-5 lg:pt-6">
      <div className="px-2 lg:px-0 lg:-ml-3">
        <IconButton icon="chevron-left" label="Back" onClick={back} />
      </div>
      <div className="flex flex-col items-center gap-4 px-4 text-center sm:flex-row sm:items-end sm:gap-6 sm:text-left lg:px-0">
        <div className="w-40 shrink-0 sm:w-44 lg:w-52">{artwork}</div>
        <div className="flex min-w-0 flex-col gap-1.5 sm:pb-1">
          <span className="text-micro font-semibold tracking-[0.08em] text-fg-2 uppercase">{eyebrow}</span>
          <h1 className="text-title font-extrabold text-balance break-words text-fg lg:text-[40px] lg:leading-[44px]">{title}</h1>
          {meta && <div className="text-body text-fg-2">{meta}</div>}
          {firstPlayed && (
            <p className="text-caption text-fg-3">
              First listen {formatDate(firstPlayed)} · Last listen {formatDate(lastPlayed ?? null)}
            </p>
          )}
          {actions && <div className="mt-2 flex flex-wrap justify-center gap-2 sm:justify-start">{actions}</div>}
        </div>
      </div>
      <div className="px-4 lg:px-0">
        <RangePicker params={params} />
      </div>
    </header>
  );
}

export function DrillSection({
  title,
  params,
  sortable = true,
  children,
}: {
  title: string;
  params: StatsParams;
  sortable?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-4 lg:px-0">
        <h2 className="text-heading font-bold text-fg">{title}</h2>
        {sortable && <SortToggle value={params.sort} onChange={params.setSort} />}
      </div>
      <div className="lg:-mx-3">{children}</div>
    </section>
  );
}

export function DrillSkeleton({ round }: { round?: boolean }) {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <div className="flex flex-col items-center gap-4 px-4 pt-[calc(var(--safe-top)+56px)] sm:flex-row sm:items-end lg:px-0 lg:pt-20">
        <Skeleton className={cn('size-40 shrink-0 sm:size-44 lg:size-52', round ? 'rounded-full' : 'rounded-lg')} />
        <div className="flex w-full max-w-sm flex-col items-center gap-2 sm:items-start">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-8 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2.5 px-4 sm:grid-cols-4 lg:px-0">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-[92px] rounded-lg" />
        ))}
      </div>
      <ListSkeleton />
    </div>
  );
}

/** 404 (never played) or a failed load. */
export function DrillError({ error, onRetry, what, search }: { error: unknown; onRetry: () => void; what: string; search: string }) {
  const back = useBack(search);
  if (isApiError(error) && error.status === 404) {
    return (
      <EmptyState
        icon="clock"
        title={`No stats for this ${what}`}
        description={`You haven't played this ${what} yet.`}
        action={<Button onClick={back}>Back to stats</Button>}
        className="pt-[calc(var(--safe-top)+64px)]"
      />
    );
  }
  return <ErrorState error={error} onRetry={onRetry} />;
}
