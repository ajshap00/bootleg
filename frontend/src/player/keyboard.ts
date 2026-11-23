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
      const s = usePlayerStore.getState();
      if (!s.current && !isPassive()) return;
      const onSlider = !!target?.closest('[role=slider]');
      switch (e.key) {
        case ' ':
          if (target?.closest('button, a, [role=menuitem]') || onSlider) return;
          e.preventDefault();
          transport.toggle();
          return;
        case 'ArrowLeft':
        case 'ArrowRight': {
          if (onSlider) return;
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
          if (!window.matchMedia('(min-width: 1024px)').matches || onSlider) return;
          e.preventDefault();
          s.setVolume(s.volume + (e.key === 'ArrowUp' ? 0.05 : -0.05));
          return;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
