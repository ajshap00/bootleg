import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { colors, fontStack } from '../design/tokens';
import {
  POLL_MS,
  hexToRgbTriplet,
  overlayVisible,
  progressFraction,
  trackKey,
} from './options';
import type { OverlayNowPlaying, OverlayOptions } from './options';

interface Received {
  np: OverlayNowPlaying;
  at: number; // local time of receipt
}

/**
 * Live now-playing feed: the event stream, with polling every 2 s whenever the stream is not
 * open. A 401 (link regenerated) stops both for good.
 */
function useNowPlaying(token: string): { data: Received | null; lastMessageAt: number; dead: boolean } {
  const [data, setData] = useState<Received | null>(null);
  const [lastMessageAt, setLastMessageAt] = useState(() => Date.now());
  const [dead, setDead] = useState(!token);

  useEffect(() => {
    if (!token) return;
    let es: EventSource | null = null;
    let stopped = false;
    let evicted = false;
    const q = `token=${encodeURIComponent(token)}`;

    const accept = (np: OverlayNowPlaying) => {
      const at = Date.now();
      setData({ np, at });
      setLastMessageAt(at);
    };
    const stop = () => {
      stopped = true;
      es?.close();
      setDead(true);
    };
    const open = () => {
      if (typeof EventSource === 'undefined' || stopped) return;
      es = new EventSource(`/api/overlay/stream?${q}`);
      es.addEventListener('nowPlaying', (e) => accept(JSON.parse((e as MessageEvent<string>).data) as OverlayNowPlaying));
      es.addEventListener('bye', (e) => {
        const reason = (JSON.parse((e as MessageEvent<string>).data) as { reason?: string }).reason;
        es?.close();
        if (reason === 'revoked') stop();
        // Too many overlays open: stay on polling, or reopening would evict another one in turn.
        if (reason === 'evicted') evicted = true;
      });
    };
    const poll = async () => {
      if (stopped || (es && es.readyState === EventSource.OPEN)) return;
      try {
        const r = await fetch(`/api/overlay/now-playing?${q}`, { cache: 'no-store' });
        if (r.status === 401) return stop();
        if (!r.ok) return;
        accept((await r.json()) as OverlayNowPlaying);
        // The server answers again: bring the stream back if the browser gave up on it.
        if (es && es.readyState === EventSource.CLOSED && !evicted) open();
      } catch {
        // Offline or server restarting: try again next tick.
      }
    };

    open();
    void poll();
    const id = window.setInterval(() => void poll(), POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(id);
      es?.close();
    };
  }, [token]);

  return { data, lastMessageAt, dead };
}

/** Re-render on a slow clock, so the stale / paused-too-long rules apply without new data. */
function useClock(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

/** Text that truncates with an ellipsis, or scrolls slowly back and forth when it overflows. */
function Marquee({ text, className }: { text: string; className: string }) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);

  useLayoutEffect(() => {
    const b = box.current;
    const i = inner.current;
    if (!b || !i) return;
    const measure = () => setOverflow(Math.max(0, Math.ceil(i.scrollWidth - b.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(b);
    return () => ro.disconnect();
  }, [text]);

  const style =
    overflow > 0
      ? ({ '--ov-dx': `-${overflow}px`, '--ov-dur': `${Math.max(8, overflow / 18 + 6)}s` } as CSSProperties)
      : undefined;
  return (
    <div ref={box} className={`ov-line ${className}`}>
      <span ref={inner} className={overflow > 0 ? 'ov-marquee' : 'ov-ellipsis'} style={style}>
        {text}
      </span>
    </div>
  );
}

/** Progress bar moved per frame (transform only, no React render), synced on every update. */
function Progress({ received }: { received: Received }) {
  const fill = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const f = progressFraction(received.np, received.at, Date.now());
      if (fill.current) fill.current.style.transform = `scaleX(${f})`;
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [received]);
  return (
    <div className="ov-progress" aria-hidden="true">
      <div ref={fill} className="ov-progress-fill" />
    </div>
  );
}

function Art({ url }: { url: string | null | undefined }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="ov-art">
      {url && !failed && <img src={url} alt="" onError={() => setFailed(true)} />}
    </div>
  );
}

function Track({ np, opts }: { np: OverlayNowPlaying; opts: OverlayOptions }) {
  const title = np.title ?? '';
  const artist = np.artist ?? '';
  if (opts.style === 'minimal') {
    return <Marquee className="ov-minimal-text" text={artist ? `${title} — ${artist}` : title} />;
  }
  return (
    <>
      <Art url={np.artworkUrl} />
      <div className="ov-text">
        <Marquee className="ov-title" text={title} />
        <Marquee className="ov-artist" text={artist} />
      </div>
    </>
  );
}

const LEAVE_MS = 450;

export function Overlay({ opts }: { opts: OverlayOptions }) {
  const { data, lastMessageAt, dead } = useNowPlaying(opts.token);
  const now = useClock(5_000);
  const np = data?.np ?? null;

  // When playback was first seen paused (local receipt time), for the paused-too-long rule.
  // Adjusted during render (React's pattern for state derived from changing input).
  const [pausedSince, setPausedSince] = useState<number | null>(null);
  if (data && data.np.playing && pausedSince !== null) setPausedSince(null);
  if (data && !data.np.playing && pausedSince === null) setPausedSince(data.at);

  // Track change: the old one slides out while the new one slides in.
  const key = trackKey(np);
  const [shown, setShown] = useState<{ key: string; np: OverlayNowPlaying } | null>(null);
  const [leaving, setLeaving] = useState<{ key: string; np: OverlayNowPlaying } | null>(null);
  if (np && key && shown?.np !== np) {
    if (shown && shown.key !== key) setLeaving(shown);
    setShown({ key, np });
  }
  useEffect(() => {
    if (!leaving) return;
    const id = window.setTimeout(() => setLeaving(null), LEAVE_MS);
    return () => window.clearTimeout(id);
  }, [leaving]);

  const visible = !dead && overlayVisible(opts, { np, lastMessageAt, pausedSince, now: Math.max(now, lastMessageAt) });

  const rootStyle = {
    '--ov-font': fontStack,
    '--ov-accent-rgb': opts.accent ? hexToRgbTriplet(opts.accent) : colors.accentRgb,
    '--ov-scale': String(opts.scale),
  } as CSSProperties;

  return (
    <div
      className={`ov-root ov-${opts.style} ov-theme-${opts.theme} ${visible ? 'ov-visible' : ''}`}
      style={rootStyle}
      aria-live="polite"
    >
      <div className="ov-box">
        <div className="ov-stage">
          {leaving && (
            <div key={`out-${leaving.key}`} className="ov-track ov-leave">
              <Track np={leaving.np} opts={opts} />
            </div>
          )}
          {shown && (
            <div key={`in-${shown.key}`} className="ov-track ov-enter">
              <Track np={shown.np} opts={opts} />
            </div>
          )}
        </div>
        {opts.progress && opts.style !== 'minimal' && data && <Progress received={data} />}
      </div>
    </div>
  );
}
