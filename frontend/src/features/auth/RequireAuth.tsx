import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { useMe } from './useMe';
import { ErrorState } from '../../ui/ErrorState';

function Splash() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="fixed inset-0 flex items-center justify-center bg-bg"
    >
      <span className="text-title font-extrabold text-fg">
        Bootleg<span className="text-accent">.</span>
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
        <ErrorState error={error} onRetry={() => void refetch()} />
      </div>
    );
  }
  if (!data) return <Navigate to="/login" replace state={{ from: location }} />;
  return children ?? <Outlet />;
}
