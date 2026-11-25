import type { KeyboardEvent } from 'react';

/** Roving focus for a role=menu: ArrowUp/Down wrap, Home/End jump. Attach to the menu's onKeyDown. */
export function menuKeyDown(e: KeyboardEvent<HTMLElement>): void {
  const keys = ['ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]:not([aria-disabled=true])')];
  if (!items.length) return;
  e.preventDefault();
  const i = items.indexOf(document.activeElement as HTMLElement);
  const next =
    e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (i + 1) % items.length : (i <= 0 ? items.length : i) - 1;
  items[next]?.focus();
}
