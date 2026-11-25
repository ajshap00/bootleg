import { useEffect } from 'react';
import { getDisplayProgress, isPassive, transport } from './connect';
import { usePlayerStore } from './store';

const TEXT_INPUT = 'input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=""], [contenteditable="true"]';

/** Global player shortcuts. Ignored while typing. */
export function usePlayerKeyboard(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest(TEXT_INPUT)) return;
      // Arrows belong to menus, dialogs, listboxes and sliders; Space keeps its own list below.
      const owned = !!target?.closest('[role=menu], [role=dialog][aria-modal=true]:not([aria-label="Now Playing"]), [role=alertdialog], [role=listbox], [role=slider]');
      const s = usePlayerStore.getState();
      if (!s.current && !isPassive()) return;
      switch (e.key) {
        case ' ':
          // Space is always play/pause, even with a track row or button focused (a focused row would
          // otherwise be clicked again and restart its song). Only controls whose own Space action
          // matters keep it: menus, listboxes, switches, checkboxes and radios.
          if (target?.closest('[role=menu], [role=menuitem], [role=listbox], [role=option], [role=switch], [role=checkbox], [role=radio], input[type=checkbox], input[type=radio]')) return;
          e.preventDefault();
          transport.toggle();
          return;
        case 'ArrowLeft':
        case 'ArrowRight': {
          if (owned) return;
          e.preventDefault();
          if (e.shiftKey) {
            if (e.key === 'ArrowLeft') transport.prev();
            else transport.next();
          } else {
            const dir = e.key === 'ArrowLeft' ? -1 : 1;
            transport.seek(getDisplayProgress().position + dir * 5);
          }
          return;
        }
        case 'ArrowUp':
        case 'ArrowDown': {
          if (!window.matchMedia('(min-width: 1024px)').matches || owned) return;
          e.preventDefault();
          s.setVolume(Math.round((s.volume + (e.key === 'ArrowUp' ? 0.05 : -0.05)) * 100) / 100);
          return;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
