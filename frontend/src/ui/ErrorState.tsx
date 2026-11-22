import { Button } from './Button';
import { EmptyState } from './EmptyState';

export interface ErrorStateProps {
  title?: string;
  /** Pass the caught error; its message is shown when it has one. */
  error?: unknown;
  message?: string;
  onRetry?: () => void;
  className?: string;
}

export function ErrorState({ title = 'Something went wrong', error, message, onRetry, className }: ErrorStateProps) {
  const text = message ?? (error instanceof Error ? error.message : 'Please try again.');
  return (
    <EmptyState
      className={className}
      icon="close"
      title={title}
      description={text}
      action={onRetry && <Button variant="primary" onClick={onRetry}>Try again</Button>}
    />
  );
}
