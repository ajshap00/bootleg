import { create } from 'zustand';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: number;
  message: string;
  action?: ToastAction;
  duration: number;
  /** Toasts sharing a group replace each other in place instead of stacking. */
  group?: string;
  /** Bumped on each in-place replace so the dismiss timer restarts. */
  version?: number;
}

interface ToastState {
  toasts: ToastItem[];
  push: (t: Omit<ToastItem, 'id'>) => number;
  dismiss: (id: number) => void;
}

let nextId = 1;
const MAX_VISIBLE = 3;

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: (t) => {
    let id = nextId++;
    set((s) => {
      const same = t.group ? s.toasts.find((x) => x.group === t.group) : undefined;
      if (same) {
        id = same.id;
        return { toasts: s.toasts.map((x) => (x.id === same.id ? { ...t, id, version: (same.version ?? 0) + 1 } : x)) };
      }
      return { toasts: [...s.toasts, { ...t, id }].slice(-MAX_VISIBLE) };
    });
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
}));

export interface ToastOptions {
  action?: ToastAction;
  /** ms before auto-dismiss. Toasts with an action default to 6s, others 3.5s. */
  duration?: number;
  /** Replace a visible toast of the same group instead of stacking (e.g. repeated removals). */
  group?: string;
}

/** Show a toast from anywhere (components, stores, the audio engine). Returns its id. */
export function toast(message: string, opts: ToastOptions = {}): number {
  return useToastStore
    .getState()
    .push({ message, action: opts.action, group: opts.group, duration: opts.duration ?? (opts.action ? 6000 : 3500) });
}

toast.dismiss = (id: number) => useToastStore.getState().dismiss(id);
