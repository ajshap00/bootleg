import type { RefObject } from 'react';

/** id of the shell's single page scroller (AppShell's <main>). */
export const PAGE_SCROLL_ID = 'page-scroll';

/**
 * The element that scrolls page content. The document itself never scrolls inside the shell
 * (html/body are overflow:hidden), so iOS cannot drag the fixed tab bar and mini player around
 * with the keyboard or rubber band. Falls back to the document scroller outside the shell (login).
 */
export function pageScroller(): HTMLElement {
  return document.getElementById(PAGE_SCROLL_ID) ?? (document.scrollingElement as HTMLElement);
}

/** RefObject view of the page scroller, for APIs that take a container ref (motion's useScroll). */
export const pageScrollRef: RefObject<HTMLElement | null> = {
  get current() {
    return pageScroller();
  },
};
