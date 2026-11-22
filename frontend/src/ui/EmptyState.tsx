import type { ReactNode } from 'react';
import { Icon } from './Icons';
import type { IconName } from './Icons';
import { cn } from './cn';

export interface EmptyStateProps {
  icon?: IconName;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center px-8 py-16 text-center', className)}>
      {icon && (
        <div className="mb-5 flex size-16 items-center justify-center rounded-full bg-surface-high text-fg-2">
          <Icon name={icon} size={28} />
        </div>
      )}
      <h2 className="text-heading font-bold text-fg">{title}</h2>
      {description && <p className="mt-2 max-w-[34ch] text-body text-fg-2 text-balance">{description}</p>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
