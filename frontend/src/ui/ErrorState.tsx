import { Button } from './Button';
import { EmptyState } from './EmptyState';

export interface ErrorStateProps {
  title?: string;
  /** Pass the caught error; its message is shown when it has one. */
  error?: unknown;
  message?: string;
  onRetry?: () => void;
  /** Secondary "Go back" action (default on when there is history). Pass false for inline errors. */
  back?: boolean | (() => void);
  className?: string;
}

export function ErrorState({ title = 'Something went wrong', error, message, onRetry, back, className }: ErrorStateProps) {
  const text = message ?? (error instanceof Error ? error.message : 'Please try again.');
  const goBack = typeof back === 'function' ? back : () => history.back();
  const showBack = back === undefined ? history.length > 1 : back !== false;
  return (
    <EmptyState
      className={className}
      icon="alert"
      title={title}
      description={text}
      action={
        (onRetry || showBack) && (
          <div className="flex flex-wrap items-center justify-center gap-3">
            {onRetry && <Button variant="primary" onClick={onRetry}>Try again</Button>}
            {showBack && <Button variant="secondary" onClick={goBack}>Go back</Button>}
          </div>
        )
      }
    />
  );
}
