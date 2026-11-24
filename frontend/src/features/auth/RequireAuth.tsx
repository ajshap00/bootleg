import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { useMe } from './useMe';
import { ErrorState } from '../../ui/ErrorState';
import { LogoMark, Wordmark } from '../../ui/Logo';

function Splash() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="fixed inset-0 flex items-center justify-center bg-bg"
    >
      <span className="flex flex-col items-center gap-5">
        <LogoMark size={64} />
        <Wordmark height={20} title={null} className="text-fg" />
      </span>
    </div>
  );
}

/** Gate: splash while resolving, /login when signed out, else children or <Outlet/>. */
export function RequireAuth({ children }: { children?: ReactNode }) {
  const { data, isPending, isError, error, refetch } = useMe();
  const location = useLocation();

  if (isPending) return <Splash />;
  // A failed background refetch keeps cached data; only show the error when there is no user.
  if (isError && data === undefined) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-bg">
        <ErrorState error={error} onRetry={() => void refetch()} downloadsLink={false} />
      </div>
    );
  }
  if (!data) return <Navigate to="/login" replace state={{ from: location }} />;
  return children ?? <Outlet />;
}
