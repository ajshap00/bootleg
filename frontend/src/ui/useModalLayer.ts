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

/** How many open layers hold each element inert; it is released when the last one closes. */
const inertHolds = new Map<HTMLElement, number>();

/** Inert every other child of <body>; returns the ones this call holds so only those are released. */
function inertOthers(node: HTMLElement): HTMLElement[] {
  let top: HTMLElement | null = node;
  while (top && top.parentElement !== document.body) top = top.parentElement;
  if (!top) return [];
  const held: HTMLElement[] = [];
  for (const el of Array.from(document.body.children)) {
    if (!(el instanceof HTMLElement) || el === top || el.hasAttribute(MODAL_EXEMPT_ATTR)) continue;
    if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
    const holds = inertHolds.get(el) ?? 0;
    // Inert for some other reason (not a layer): leave it alone.
    if (holds === 0 && el.inert) continue;
    inertHolds.set(el, holds + 1);
    el.inert = true;
    held.push(el);
  }
  return held;
}

function releaseInert(held: HTMLElement[]): void {
  for (const el of held) {
    const holds = (inertHolds.get(el) ?? 1) - 1;
    if (holds > 0) {
      inertHolds.set(el, holds);
    } else {
      inertHolds.delete(el);
      el.inert = false;
    }
  }
}

/**
 * For each element that took focus, the element focus came from (null: nothing was focused).
 * A child's autoFocus runs before the layer's effect, so this recovers the real opener.
 */
const focusedFrom = new WeakMap<Element, Element | null>();
if (typeof document !== 'undefined') {
  document.addEventListener(
    'focusin',
    (e) => {
      if (e.target instanceof Element) focusedFrom.set(e.target, e.relatedTarget instanceof Element ? e.relatedTarget : null);
    },
    true,
  );
}

/** The element focused before the layer opened, even when a child inside it already autofocused. */
function openerOf(node: HTMLElement): HTMLElement | null {
  let el: Element | null | undefined = document.activeElement;
  // Walk back through focus moves that stayed inside the layer.
  for (let i = 0; el && node.contains(el) && i < 5; i++) el = focusedFrom.get(el);
  return el instanceof HTMLElement && el !== document.body && !node.contains(el) ? el : null;
}

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

/** Focusing a text field on a touch screen raises the keyboard: never do that just to restore focus. */
function raisesKeyboard(el: HTMLElement): boolean {
  if (!window.matchMedia?.('(pointer: coarse)').matches) return false;
  if (el instanceof HTMLTextAreaElement || el.isContentEditable) return true;
  return el instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(el.type);
}

export interface ModalLayerOptions {
  /** Make the rest of the page inert (dialogs). Off for popover menus, whose click-outside backdrop is a sibling. */
  inert?: boolean;
  /**
   * What takes focus on open: the first control (default), or the layer root itself, so Space and
   * Enter reach page-level shortcuts (play/pause) instead of pressing a button.
   */
  focus?: 'first' | 'container';
}

/**
 * Modal focus management for sheets, dialogs and menus while `active`:
 * moves focus inside (first control or the layer itself, per `focus`) unless a child already took it,
 * traps Tab, closes on Escape (unless a child handled it first), optionally inerts the page,
 * and on close returns focus to the element that opened it.
 */
export function useModalLayer(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onClose: () => void,
  { inert = true, focus = 'first' }: ModalLayerOptions = {},
): void {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!active) return;
    const node = ref.current;
    if (!node) return;
    const opener = openerOf(node);
    const layer: Layer = { node: () => ref.current, close: () => closeRef.current() };
    stack.push(layer);
    const held = inert ? inertOthers(node) : [];

    if (!node.contains(document.activeElement)) {
      const target = (focus === 'first' && focusables(node)[0]) || node;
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
      releaseInert(held);
      // A newer layer opened from this one (a menu item opening a sheet) keeps its focus.
      if (wasTop && opener?.isConnected && !opener.closest('[inert]') && !raisesKeyboard(opener)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [active, ref, inert, focus]);
}
