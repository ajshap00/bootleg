import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { IconButton } from './IconButton';

export interface PageHeaderProps {
  title: string;
  /** Line under the title (e.g. the stats range). */
  subtitle?: ReactNode;
  /** Beside the title, bottom-aligned (e.g. a link to a related page). */
  actions?: ReactNode;
  /** Replaces the default bottom margin (cn is a plain join, so margins cannot be overridden by appending). */
  className?: string;
}

/**
 * Header for pages without artwork: filled back circle (as on detail pages; phone only) above a large
 * title. The page supplies the gutter and the top safe-area padding.
 */
export function PageHeader({ title, subtitle, actions, className }: PageHeaderProps) {
  const navigate = useNavigate();
  return (
    <header className={className ?? 'mb-4 lg:mb-6'}>
      <IconButton
        icon="chevron-left"
        label="Back"
        variant="filled"
        className="bg-black/35 lg:hidden"
        onClick={() => void navigate(-1)}
      />
      <div className="mt-2 flex items-end justify-between gap-3 lg:mt-0">
        <div className="min-w-0">
          <h1 className="text-display font-extrabold text-fg">{title}</h1>
          {subtitle && <p className="mt-1 text-body text-fg-2">{subtitle}</p>}
        </div>
        {actions}
      </div>
    </header>
  );
}
