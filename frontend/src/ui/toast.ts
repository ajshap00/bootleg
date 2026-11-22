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
    const id = nextId++;
    set((s) => ({ toasts: [...s.toasts, { ...t, id }].slice(-MAX_VISIBLE) }));
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
}));

export interface ToastOptions {
  action?: ToastAction;
  /** ms before auto-dismiss. Toasts with an action default to 6s, others 3.5s. */
  duration?: number;
}

/** Show a toast from anywhere (components, stores, the audio engine). Returns its id. */
export function toast(message: string, opts: ToastOptions = {}): number {
  return useToastStore
    .getState()
    .push({ message, action: opts.action, duration: opts.duration ?? (opts.action ? 6000 : 3500) });
}

toast.dismiss = (id: number) => useToastStore.getState().dismiss(id);
