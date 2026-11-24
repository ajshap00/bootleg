import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { isGestureActive } from '../player/gesture';

const KEY = 'bootleg-fps';

/** `?fps=1` turns the readout on (remembered on this device), `?fps=0` turns it off again. */
function readEnabled(): boolean {
  const q = new URLSearchParams(window.location.search).get('fps');
  try {
    if (q === '1') localStorage.setItem(KEY, '1');
    else if (q === '0') localStorage.removeItem(KEY);
    return localStorage.getItem(KEY) === '1';
  } catch {
    return q === '1';
  }
}

const enabled = typeof window !== 'undefined' && readEnabled();

/** A gesture counts until this long after the last finger lifts (the settle). */
const TAIL_MS = 400;

interface Stats {
  frames: number;
  dropped: number;
  worst: number;
  long: number;
  start: number;
}

const fresh = (now: number): Stats => ({ frames: 0, dropped: 0, worst: 0, long: 0, start: now });

/**
 * Opt-in frame readout for measuring on a real phone: main-thread frame rate (requestAnimationFrame)
 * for the last second, and the same for the last gesture (finger down, or the Now Playing sheet
 * moving, until it settles). Native scrolling runs on the compositor, so a smooth swipe can still
 * read fewer frames here; it shows what the main thread managed. Renders nothing when off.
 */
export function FpsHud() {
  const out = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!enabled) return;
    let raf = 0;
    let last = performance.now();
    const recent: number[] = [];
    let second = fresh(last);
    let gesture: Stats | null = null;
    let lastGesture = '';
    let touches = 0;
    let quietSince = 0;
    let longObserved = false;
    let nowLine = '';
    const onTouch = (e: TouchEvent) => {
      touches = e.touches.length;
    };
    window.addEventListener('touchstart', onTouch, { capture: true, passive: true });
    window.addEventListener('touchend', onTouch, { capture: true, passive: true });
    window.addEventListener('touchcancel', onTouch, { capture: true, passive: true });
    let observer: PerformanceObserver | null = null;
    if (PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
      longObserved = true;
      observer = new PerformanceObserver((list) => {
        if (gesture) gesture.long += list.getEntries().length;
      });
      observer.observe({ type: 'longtask' });
    }
    const describe = (w: Stats, now: number) => {
      const secs = Math.max(0.001, (now - w.start) / 1000);
      const long = longObserved ? ` · ${w.long} long` : '';
      return `${Math.round(w.frames / secs)} fps · ${w.dropped} dropped · worst ${Math.round(w.worst)} ms${long}`;
    };
    const paint = () => {
      if (out.current) out.current.textContent = `${nowLine}\n${lastGesture || 'gesture: none yet'}`;
    };
    const tick = (now: number) => {
      const d = now - last;
      last = now;
      recent.push(d);
      if (recent.length > 120) recent.shift();
      // The display's frame interval (8.3 ms at 120 Hz, 16.7 ms at 60 Hz), from the typical frame.
      const budget = [...recent].sort((a, b) => a - b)[recent.length >> 1] ?? 16.7;
      const dropped = Math.max(0, Math.round(d / budget) - 1);
      for (const w of gesture ? [second, gesture] : [second]) {
        w.frames++;
        w.dropped += dropped;
        w.worst = Math.max(w.worst, d);
      }
      const busy = touches > 0 || isGestureActive();
      if (busy) quietSince = 0;
      else if (!quietSince) quietSince = now;
      if (busy && !gesture) gesture = fresh(now);
      if (gesture && !busy && now - quietSince > TAIL_MS) {
        lastGesture = `gesture: ${describe(gesture, now)}`;
        gesture = null;
        paint();
      }
      if (now - second.start >= 1000) {
        nowLine = `now: ${describe(second, now)} (${budget.toFixed(1)} ms)`;
        second = fresh(now);
        paint();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener('touchstart', onTouch, { capture: true });
      window.removeEventListener('touchend', onTouch, { capture: true });
      window.removeEventListener('touchcancel', onTouch, { capture: true });
    };
  }, []);
  if (!enabled) return null;
  // On body, after the portalled overlays (Now Playing, sheets), so it stays readable over them.
  return createPortal(
    <div
      ref={out}
      aria-hidden="true"
      data-fps-hud=""
      className="pointer-events-none fixed left-2 z-[2147483647] rounded-sm bg-black/75 px-1.5 py-1 font-mono text-[10px] leading-tight whitespace-pre text-white tabular"
      style={{ top: 'calc(var(--safe-top, 0px) + 4px)' }}
    />,
    document.body,
  );
}
