import { isApiError } from '../api/client';
import { useIsOffline } from '../api/connectivity';
import { Button } from './Button';
import { EmptyState } from './EmptyState';
import { PressableLink } from './Pressable';

export interface ErrorStateProps {
  title?: string;
  /** Pass the caught error: its kind picks the copy (not found, offline, server fault), else its message is shown. */
  error?: unknown;
  message?: string;
  /** What failed to load ("album", "artist"): a 404 then reads "Album not found" instead of a load failure. */
  kind?: string;
  onRetry?: () => void;
  /** Secondary "Go back" action (default on when there is history). Pass false for inline errors. */
  back?: boolean | (() => void);
  className?: string;
  /** Offline: offer the downloads (default). False where leaving is no way out (sign-in, overlays). */
  downloadsLink?: boolean;
}

interface Copy {
  title: string;
  message: string;
  retry: boolean;
  offline?: boolean;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Copy for a failed load. A 404 for a known kind is a dead end (no retry); no response at all, or a
 * proxy answering for a stopped server, is a connection problem; other 5xx are the server's fault.
 */
function describe({ title, error, message, kind, offline }: Pick<ErrorStateProps, 'title' | 'error' | 'message' | 'kind'> & { offline: boolean }): Copy {
  const status = isApiError(error) ? error.status : null;
  if (status === 404 && kind) {
    return { title: `${capitalize(kind)} not found`, message: 'It may have been removed, or the link is wrong.', retry: false };
  }
  // Known offline (no network, or the service worker answered for a server it could not reach).
  if (offline || (isApiError(error) && error.error === 'offline')) {
    return { title: title ?? "You're offline", message: title ? "You're offline." : 'This needs a connection. Your downloaded music is in your Library.', retry: false, offline: true };
  }
  // The server is up but Spotify rate limited it (503 spotify_paused): catalog pages come back later.
  if (status === 503 && isApiError(error) && error.error === 'spotify_paused') {
    return { title: title ?? 'Spotify is temporarily unavailable', message: 'Try again later.', retry: true };
  }
  // client.ts: network failures are status 0; a proxy's 502-504 has no JSON body (code http_error).
  const unreachable =
    status === 0 || (status !== null && status >= 502 && status <= 504 && isApiError(error) && error.error === 'http_error');
  if (unreachable) {
    return { title: title ?? "Can't reach the server", message: 'Check your connection and try again.', retry: true };
  }
  if (status !== null && status >= 500) {
    return { title: title ?? 'Something went wrong', message: 'The server ran into a problem. Try again in a moment.', retry: true };
  }
  return {
    title: title ?? 'Something went wrong',
    message: message ?? (error instanceof Error && error.message ? error.message : 'Please try again.'),
    retry: true,
  };
}

export function ErrorState({ title, error, message, kind, onRetry, back, className, downloadsLink = true }: ErrorStateProps) {
  const copy = describe({ title, error, message, kind, offline: useIsOffline() });
  if (copy.offline) {
    return (
      <EmptyState
        className={className}
        icon="offline"
        title={copy.title}
        description={copy.message}
        action={
          (downloadsLink || onRetry) && (
            <div className="flex flex-wrap items-center justify-center gap-3">
              {downloadsLink && (
                <PressableLink to="/library/downloads" className="fill-solid inline-flex min-h-11 items-center rounded-full px-6 text-body font-semibold">
                  Go to Downloads
                </PressableLink>
              )}
              {onRetry && <Button variant="secondary" onClick={onRetry}>Try again</Button>}
            </div>
          )
        }
      />
    );
  }
  const goBack = typeof back === 'function' ? back : () => history.back();
  const showBack = back === undefined ? history.length > 1 : back !== false;
  const retry = copy.retry ? onRetry : undefined;
  return (
    <EmptyState
      className={className}
      icon="alert"
      title={copy.title}
      description={copy.message}
      action={
        (retry || showBack) && (
          <div className="flex flex-wrap items-center justify-center gap-3">
            {retry && <Button variant="primary" onClick={retry}>Try again</Button>}
            {showBack && <Button variant={retry ? 'secondary' : 'primary'} onClick={goBack}>Go back</Button>}
          </div>
        )
      }
    />
  );
}
