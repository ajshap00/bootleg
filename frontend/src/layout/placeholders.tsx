import { useNavigate } from 'react-router';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Skeleton, SkeletonArtwork, SkeletonCard, SkeletonText, SkeletonTrackRow } from '../ui/Skeleton';
import type { IconName } from '../ui/Icons';
import { useDocumentTitle } from '../ui/useDocumentTitle';

type Variant = 'home' | 'grid' | 'list' | 'detail' | 'empty';

export interface PlaceholderProps {
  title: string;
  variant?: Variant;
  icon?: IconName;
  description?: string;
}

const PAGE = 'px-4 pt-[calc(var(--safe-top)+20px)] pb-6 lg:px-8 lg:pt-8';

function Title({ children }: { children: string }) {
  return <h1 className="mb-5 text-display font-extrabold text-fg">{children}</h1>;
}

/** 404 route. */
export function NotFound() {
  useDocumentTitle('Page not found');
  const navigate = useNavigate();
  return (
    <div className={PAGE}>
      <EmptyState
        icon="alert"
        title="Page not found"
        description="That page does not exist or has moved."
        action={
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button variant="primary" onClick={() => void navigate('/')}>Home</Button>
            <Button variant="secondary" onClick={() => history.back()}>Go back</Button>
          </div>
        }
      />
    </div>
  );
}

/** Stand-in page. Later phases replace each route's element with the real feature. */
export function Placeholder({ title, variant = 'list', icon = 'library', description }: PlaceholderProps) {
  if (variant === 'empty') {
    return (
      <div className={PAGE}>
        <Title>{title}</Title>
        <EmptyState
          icon={icon}
          title={`${title} is on the way`}
          description={description ?? 'This screen is being built.'}
          action={<Button variant="secondary" onClick={() => history.back()}>Go back</Button>}
        />
      </div>
    );
  }

  if (variant === 'detail') {
    return (
      <div className={`${PAGE} flex flex-col items-center gap-5`}>
        <SkeletonArtwork shape="lg" className="w-[min(62vw,260px)]" />
        <div className="w-full max-w-sm text-center">
          <h1 className="text-title font-extrabold text-fg">{title}</h1>
          <SkeletonText lines={2} className="mt-3 items-center" />
        </div>
        <div className="w-full max-w-2xl">
          {Array.from({ length: 6 }, (_, i) => (
            <SkeletonTrackRow key={i} />
          ))}
        </div>
      </div>
    );
  }

  if (variant === 'grid' || variant === 'home') {
    return (
      <div className={PAGE}>
        <Title>{title}</Title>
        {variant === 'home' && (
          <>
            <Skeleton className="mb-3 h-5 w-40" />
            <div className="mb-8 grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 lg:grid-cols-5">
              {Array.from({ length: 5 }, (_, i) => (
                <SkeletonCard key={i} />
              ))}
            </div>
            <Skeleton className="mb-2 h-5 w-32" />
          </>
        )}
        {variant === 'home' ? (
          <div className="-mx-4">
            {Array.from({ length: 4 }, (_, i) => (
              <SkeletonTrackRow key={i} />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 lg:grid-cols-5">
            {Array.from({ length: 10 }, (_, i) => (
              <SkeletonCard key={i} round={title === 'Artists'} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={PAGE}>
      <Title>{title}</Title>
      <div className="-mx-4">
        {Array.from({ length: 8 }, (_, i) => (
          <SkeletonTrackRow key={i} />
        ))}
      </div>
    </div>
  );
}
