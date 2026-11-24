import { useEffect } from 'react';

const APP = 'Bootleg';

/**
 * Sets the tab title to "<title> · Bootleg" ("Bootleg" alone while `title` is unknown, e.g. loading).
 * Call it from page components, above any early return. No restore on unmount: during a page
 * transition the old page unmounts after the new one has already set its title.
 */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    document.title = title ? `${title} · ${APP}` : APP;
  }, [title]);
}
