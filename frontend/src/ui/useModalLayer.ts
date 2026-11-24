import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** Marks body children that stay interactive under a modal (the toast host: Undo, live announcements). */
export const MODAL_EXEMPT_ATTR = 'data-modal-exempt';

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[contenteditable=""],[contenteditable="true"]';

interface Layer {
  node: () => HTMLElement | null;
  close: () => void;
}

/** Open layers, oldest first. Only the top one traps Tab and answers Escape. */
const stack: Layer[] = [];

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.closest('[inert]') && el.getClientRects().length > 0,
  );
}

/** Inert every other child of <body>; returns the ones this call flipped so only those are restored. */
function inertOthers(node: HTMLElement): HTMLElement[] {
  let top: HTMLElement | null = node;
  while (top && top.parentElement !== document.body) top = top.parentElement;
  if (!top) return [];
  const flipped: HTMLElement[] = [];
  for (const el of Array.from(document.body.children)) {
    if (!(el instanceof HTMLElement) || el === top || el.inert || el.hasAttribute(MODAL_EXEMPT_ATTR)) continue;
    if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
    el.inert = true;
    flipped.push(el);
  }
  return flipped;
}

export interface ModalLayerOptions {
  /** Make the rest of the page inert (dialogs). Off for popover menus, whose click-outside backdrop is a sibling. */
  inert?: boolean;
}

/**
 * Modal focus management for sheets, dialogs and menus while `active`:
 * moves focus inside (first control, else the layer itself) unless a child already took it,
 * traps Tab, closes on Escape (unless a child handled it first), optionally inerts the page,
 * and on close returns focus to the element that opened it.
 */
export function useModalLayer(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onClose: () => void,
  { inert = true }: ModalLayerOptions = {},
): void {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!active) return;
    const node = ref.current;
    if (!node) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const layer: Layer = { node: () => ref.current, close: () => closeRef.current() };
    stack.push(layer);
    const flipped = inert ? inertOthers(node) : [];

    if (!node.contains(document.activeElement)) {
      const target = focusables(node)[0] ?? node;
      if (target === node && !node.hasAttribute('tabindex')) node.tabIndex = -1;
      target.focus({ preventScroll: true });
    }

    const isTop = () => stack[stack.length - 1] === layer;

    const onTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !isTop()) return;
      const el = layer.node();
      if (!el) return;
      const items = focusables(el);
      if (items.length === 0) {
        e.preventDefault();
        el.focus({ preventScroll: true });
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const current = document.activeElement;
      if (!el.contains(current)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus({ preventScroll: true });
      } else if (e.shiftKey && (current === first || current === el)) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!e.shiftKey && current === last) {
        e.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    // Bubble phase: a field inside that uses Escape itself (suggestion list, filter) calls preventDefault first.
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !isTop()) return;
      e.preventDefault();
      layer.close();
    };
    // Capture for Tab: panels may stop propagation of their keys to keep global shortcuts quiet.
    window.addEventListener('keydown', onTab, true);
    window.addEventListener('keydown', onEscape);

    return () => {
      window.removeEventListener('keydown', onTab, true);
      window.removeEventListener('keydown', onEscape);
      const at = stack.indexOf(layer);
      const wasTop = at === stack.length - 1;
      if (at >= 0) stack.splice(at, 1);
      for (const el of flipped) el.inert = false;
      // A newer layer opened from this one (a menu item opening a sheet) keeps its focus.
      if (wasTop && opener?.isConnected && !opener.closest('[inert]')) opener.focus({ preventScroll: true });
    };
  }, [active, ref, inert]);
}
