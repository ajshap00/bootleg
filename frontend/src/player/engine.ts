import { api } from '../api/client';
import type { Track } from '../api/types';
import { toast } from '../ui/toast';
import { isOffline } from '../api/connectivity';
import { downloadedIdFor } from '../features/downloads/store';
import { effectiveDuration, pastEnd } from './endGuard';
import { eqBeforePlay, registerEqElement, setElementLevel, setEqCaptureListener } from './eq';
import { gaplessStep, silentWav } from './gapless';
import { levelGainDb, volumeFactor } from './leveling';
import { setProgress, useProgress } from './progress';
import { isResolveOnPlay, isResolveOnPlayId, resolveTrack } from './resolveOnPlay';
import { usePlayerStore } from './store';
import type { QueueItem } from './store';

// A cold resolve is ~1 s, but the server's fallback path waits out a pre-roll ad (up to ~20 s).
const STALL_MS = 30_000;
const HISTORY_SECONDS = 30;
const RESUME_MIN_DURATION = 600;
const RESUME_INTERVAL_MS = 10_000;
const PREPARE_TTL_MS = 20 * 60_000;
const MAX_CONSECUTIVE_FAILURES = 5;
/** Position publish rate. A bar moves about 2 px/s, so 4 Hz is indistinguishable from per-frame. */
const PUBLISH_MS = 250;
const POSITION_KEY = 'bootleg-player-position';
const POSITION_SAVE_MS = 5_000;

/** Crossfade needs a second element with writable volume: desktop browsers only. */
export function crossfadeAvailable(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
  return !ios && !standalone;
}

const streamUrl = (videoId: string) => `/api/stream/${encodeURIComponent(videoId)}`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

interface Session {
  token: number;
  item: QueueItem | null;
  start: number;
  /** Segment end in media time, or null for whole-video tracks. */
  end: number | null;
  duration: number;
  playedSec: number;
  lastTime: number;
  historyPosted: boolean;
  advanced: boolean;
  userSeeked: boolean;
  maxTime: number;
  /** performance.now() when currentTime last moved forward (or the user seeked). */
  progressAt: number;
  /** The track has started playing: upcoming tracks may now be prepared (they would compete with its start). */
  started: boolean;
}

const emptySession = (): Session => ({
  token: 0,
  item: null,
  start: 0,
  end: null,
  duration: 0,
  playedSec: 0,
  lastTime: 0,
  historyPosted: false,
  advanced: false,
  userSeeked: false,
  maxTime: 0,
  progressAt: 0,
  started: false,
});

interface Fade {
  from: HTMLAudioElement;
  to: HTMLAudioElement;
  startedAt: number;
  durationMs: number;
  timer: number;
}

class Engine {
  private primary: HTMLAudioElement;
  private secondary: HTMLAudioElement | null = null;
  private el: HTMLAudioElement;
  private loadedVideo = new WeakMap<HTMLAudioElement, string>();
  private pendingSeek = new WeakMap<HTMLAudioElement, number>();
  /** Leveling share of `element.volume` (1 when the element's GainNode carries the gain). */
  private levelFactor = new WeakMap<HTMLAudioElement, number>();
  private session: Session = emptySession();
  private expectPause = false;
  private handoff: { videoId: string; end: number } | null = null;
  private crossfadeUid: string | null = null;
  private fade: Fade | null = null;
  private stallTimer: number | undefined;
  private endTimer: number | undefined;
  private resumeTimer: number | undefined;
  private raf = 0;
  private lastSave = 0;
  private crossfadeSuppressed = false;
  /** Next track loaded into the idle element for a gapless handoff (or a skip to it). */
  private preload: { el: HTMLAudioElement; uid: string; videoId: string } | null = null;
  /** A gapless handoff waiting for the next element's play() to settle. */
  private gaplessPending: object | null = null;
  /** Session token whose gapless handoff was refused: let it end normally. */
  private gaplessOff = -1;
  private gaplessTimer: number | undefined;
  /** Idle element playing silence (or the previous track's tail) while the current one loads. */
  private silent: HTMLAudioElement | null = null;
  /** The idle element has been started inside a user gesture (iOS needs that once per element). */
  private unlocked = false;
  /** Position restored from the previous launch, applied when the track first loads. */
  private restorePosition: { uid: string; position: number } | null = null;
  private failures = 0;
  private started = false;
  /** Token of a load waiting for its resolve-on-play track to resolve; the element is idle meanwhile. */
  private resolvingToken: number | null = null;
  /** Called when the browser refuses play() without a user gesture (Connect shows "Tap to play here"). */
  onAutoplayBlocked: (() => void) | null = null;

  constructor() {
    this.primary = this.createElement();
    this.el = this.primary;
    setEqCaptureListener(() => this.refreshLevels(false));
    onLoudness = (videoId) => this.refreshLevels(true, videoId);
  }

  private createElement(): HTMLAudioElement {
    const a = document.createElement('audio');
    a.preload = 'auto';
    a.setAttribute('playsinline', '');
    a.setAttribute('webkit-playsinline', '');
    a.dataset.bootlegAudio = '';
    a.style.display = 'none';
    document.body.appendChild(a);
    const on = <K extends keyof HTMLMediaElementEventMap>(type: K, fn: (a: HTMLAudioElement) => void) =>
      a.addEventListener(type, () => fn(a));
    on('loadedmetadata', (el) => this.onMetadata(el));
    on('durationchange', (el) => el === this.el && this.syncDuration());
    on('progress', (el) => el === this.el && this.syncBuffered());
    on('playing', (el) => this.onPlaying(el));
    on('pause', (el) => this.onPause(el));
    on('waiting', (el) => el === this.el && this.onWaiting());
    on('canplay', (el) => el === this.el && this.onCanPlay());
    on('timeupdate', (el) => el === this.el && this.onTimeUpdate(el));
    on('seeking', (el) => el === this.el && this.clearEndTimer());
    on('ended', (el) => el === this.el && this.onEnded());
    on('error', (el) => this.onError(el));
    registerEqElement(a);
    return a;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    usePlayerStore.subscribe((s, p) => {
      if (s.loadToken !== p.loadToken) {
        if (s.current) this.load(s.current, s.loadToken);
        else this.stopAll();
      } else if (s.playing !== p.playing) {
        this.applyPlaying(s.playing);
      }
      if (s.current && (s.nextUp !== p.nextUp || s.queue !== p.queue || s.index !== p.index)) {
        this.prepareUpcoming(s.current.track);
      }
      if (s.leveling !== p.leveling) this.refreshLevels(true);
      if (s.volume !== p.volume) this.applyVolume();
      if (s.seekRequest && s.seekRequest !== p.seekRequest) this.applySeek(s.seekRequest.position);
    });
    this.applyVolume();
    this.restoreLast();
  }

  /** Hold crossfade off (sleep timer end-of-track) without touching the user's setting. */
  setCrossfadeSuppressed(on: boolean): void {
    this.crossfadeSuppressed = on;
  }

  /** Show the persisted last track at its saved position, paused. Nothing loads until play. */
  private restoreLast(): void {
    const cur = usePlayerStore.getState().current;
    if (!cur) return;
    const dur = cur.track.segmentEnd != null ? Math.max(0, cur.track.segmentEnd - (cur.track.segmentStart ?? 0)) : cur.track.duration;
    let position = 0;
    try {
      const saved = JSON.parse(localStorage.getItem(POSITION_KEY) ?? 'null') as { uid?: string; position?: number } | null;
      if (saved?.uid === cur.uid && typeof saved.position === 'number' && saved.position > 1 && saved.position < dur - 2) {
        position = saved.position;
        this.restorePosition = { uid: cur.uid, position };
      }
    } catch {
      /* storage unavailable */
    }
    setProgress({ position, duration: dur, buffered: 0 });
  }

  private savePosition(force = false): void {
    const item = this.session.item;
    const now = performance.now();
    if (!item || (!force && now - this.lastSave < POSITION_SAVE_MS)) return;
    this.lastSave = now;
    try {
      localStorage.setItem(POSITION_KEY, JSON.stringify({ uid: item.uid, position: Math.floor(useProgress.getState().position) }));
    } catch {
      /* storage unavailable */
    }
  }

  /** Current media element, for diagnostics and tests. */
  get element(): HTMLAudioElement {
    return this.el;
  }

  // ----- loading -----

  /** `direct`: play a resolve-on-play id's own stream (offline: the downloaded copy the SW serves). */
  private load(item: QueueItem, token: number, direct = false): void {
    this.resolvingToken = null;
    if (!direct && isResolveOnPlay(item.track)) {
      this.resolveThenLoad(item, token);
      return;
    }
    const adopt = this.crossfadeUid === item.uid;
    this.crossfadeUid = null;
    this.gaplessPending = null;
    if (!adopt) this.finishFade();
    this.clearTimers();

    const track = item.track;
    const start = track.segmentStart ?? 0;
    const end = track.segmentEnd ?? null;
    const prevHandoff = this.handoff;
    this.handoff = null;

    this.session = {
      ...emptySession(),
      token,
      item,
      start,
      end,
      duration: end !== null ? Math.max(0, end - start) : track.duration,
      lastTime: start,
      maxTime: start,
    };
    setProgress({ position: 0, duration: this.session.duration, buffered: 0 });

    const el = this.el;
    const playing = usePlayerStore.getState().playing;
    if (!playing) this.stopSilence();
    const continuing = prevHandoff?.videoId === track.videoId && Math.abs(start - prevHandoff.end) < 2;

    const pre = this.preload;
    if (adopt) {
      // Crossfade or a gapless handoff already started this element on the right source.
      this.session.started = true;
    } else if (playing && this.unlocked && pre && pre.uid === item.uid && this.loadedVideo.get(pre.el) === track.videoId && !pre.el.error) {
      // Skipped to the preloaded next track: play its buffered element; the old one plays until it starts.
      this.preload = null;
      this.stopSilence();
      this.el = pre.el;
      if (!el.paused && pre.el.readyState >= 3) this.silent = el;
      else if (!el.paused || el.ended) {
        this.silent = el;
        void this.playSilence(el);
      }
      this.session.started = true;
      this.applyVolume();
      usePlayerStore.getState().setStatus('loading');
      this.play(pre.el);
    } else if (continuing && this.loadedVideo.get(el) === track.videoId && Math.abs(el.currentTime - start) < 2) {
      // Adjacent segment of the same video: keep playing, only the track changes.
      this.session.started = true;
      this.syncDuration();
      usePlayerStore.getState().setStatus(playing ? 'playing' : 'paused');
    } else if (this.loadedVideo.get(el) === track.videoId && el.readyState > 0) {
      // Source already loaded: no stream start to protect.
      this.session.started = true;
      el.currentTime = start;
      if (playing) {
        this.play(el);
        if (!el.paused) usePlayerStore.getState().setStatus('playing');
      }
    } else {
      this.keepAlive();
      this.pendingSeek.delete(el);
      if (start > 0) this.pendingSeek.set(el, start);
      this.setSource(el, track.videoId, downloadedIdFor(track));
      this.applyVolume();
      usePlayerStore.getState().setStatus('loading');
      if (playing) this.play(el);
    }

    const restore = this.restorePosition;
    this.restorePosition = null;
    if (restore?.uid === item.uid) this.applySeek(restore.position);
    if (playing) this.armStall();
    this.startResume(track);
    this.prepareUpcoming(track);
    if (this.raf === 0 && playing) this.startFrameLoop();
  }

  /** Resolve-on-play tracks have no audio: swap in the server's playable match, then load that. */
  private resolveThenLoad(item: QueueItem, token: number): void {
    // Offline: a downloaded album keeps its catalog ids, and the SW serves /api/stream/<that id>
    // (a match resolved earlier this session was never downloaded under its own id).
    if (isOffline()) return this.load(item, token, true);
    this.gaplessPending = null;
    this.finishFade();
    this.clearTimers();
    this.keepAlive();
    this.pauseEl(this.el);
    this.handoff = null;
    this.resolvingToken = token;
    this.session = { ...emptySession(), token, item, duration: item.track.duration };
    setProgress({ position: 0, duration: item.track.duration, buffered: 0 });
    usePlayerStore.getState().setStatus('loading');
    const stillWanted = () => this.resolvingToken === token && this.session.token === token;
    resolveTrack(item.track.videoId)
      .then((match) => {
        if (!stillWanted()) return;
        if (!match) return this.skipUnresolved(item, `Couldn't find ${item.track.title} to play`);
        const store = usePlayerStore.getState();
        store.replaceTrack(item.uid, match);
        this.load({ uid: item.uid, track: match }, token);
      })
      .catch(() => {
        if (!stillWanted()) return;
        if (isOffline()) this.load(item, token, true); // went offline while resolving
        else this.skipUnresolved(item, `Couldn't play ${item.track.title} — skipped`);
      });
  }

  private skipUnresolved(item: QueueItem, message: string): void {
    this.resolvingToken = null;
    // Nothing loaded for this item: a later play retries the resolve instead of resuming the old source.
    this.session = emptySession();
    toast(message);
    this.failures += 1;
    if (this.failures >= MAX_CONSECUTIVE_FAILURES || isOffline()) {
      this.failures = 0;
      usePlayerStore.setState({ playing: false, status: 'paused' });
      return;
    }
    if (usePlayerStore.getState().current?.uid === item.uid) usePlayerStore.getState().next(false);
  }

  private stopAll(): void {
    this.resolvingToken = null;
    this.gaplessPending = null;
    this.finishFade();
    this.clearTimers();
    this.stopSilence();
    this.pauseEl(this.el);
    this.session = emptySession();
    setProgress({ position: 0, duration: 0, buffered: 0 });
    usePlayerStore.getState().setStatus('idle');
  }

  private play(el: HTMLAudioElement): void {
    const token = this.session.token;
    eqBeforePlay();
    this.unlock();
    const p = el.play();
    p?.catch((err: unknown) => {
      if (!(err instanceof DOMException)) return;
      if (err.name === 'AbortError') return;
      if (err.name === 'NotAllowedError') {
        // Autoplay policy: wait for a user gesture instead of skipping.
        usePlayerStore.setState({ playing: false, status: 'paused' });
        this.onAutoplayBlocked?.();
        return;
      }
      if (token === this.session.token) this.fail();
    });
  }

  private pauseEl(el: HTMLAudioElement): void {
    this.expectPause = true;
    el.pause();
    this.expectPause = false;
  }

  private applyPlaying(playing: boolean): void {
    if (!playing) this.stopSilence();
    if (this.resolvingToken !== null) return; // load() reads `playing` once the match arrives
    if (!this.session.item) {
      // Restored from a previous launch: nothing loaded yet, so load on first play.
      const st = usePlayerStore.getState();
      if (!playing || !st.current) return;
      this.load(st.current, st.loadToken); // applies restorePosition
      return;
    }
    if (playing) {
      this.play(this.el);
      if (this.fade) this.play(this.fade.from);
      this.armStall();
      this.startFrameLoop();
    } else {
      this.pauseEl(this.el);
      if (this.fade) this.pauseEl(this.fade.from);
      this.stopSilence();
      this.gaplessPending = null;
      this.clearStall();
      this.clearEndTimer();
      this.reportResume();
      this.savePosition(true);
    }
  }

  // ----- volume leveling -----

  /**
   * Set an element's leveling gain for the video it has loaded: on its GainNode when the EQ graph
   * captured it (boost and cut), else as a cut through `element.volume`. iOS ignores `volume`, so
   * there leveling works only with the experimental EQ on.
   */
  private applyLevel(el: HTMLAudioElement, ramp: boolean): void {
    const videoId = this.loadedVideo.get(el);
    const db = videoId && usePlayerStore.getState().leveling ? levelGainDb(loudness.get(videoId)) : 0;
    const carried = setElementLevel(el, db, ramp && !el.paused);
    this.levelFactor.set(el, carried ? 1 : volumeFactor(db));
  }

  /** Re-level every element (or only those playing `videoId`), then re-apply volume if any changed. */
  private refreshLevels(ramp: boolean, videoId?: string): void {
    let matched = false;
    for (const el of [this.primary, this.secondary]) {
      if (el && (videoId === undefined || this.loadedVideo.get(el) === videoId)) {
        this.applyLevel(el, ramp);
        matched = true;
      }
    }
    if (matched) this.applyVolume();
  }

  /** Point an element at a new source, with that track's level set before any sound. */
  private setSource(el: HTMLAudioElement, videoId: string, downloadedId: string | null): void {
    this.loadedVideo.set(el, videoId);
    el.loop = false;
    if (!loudness.has(videoId)) prepareStream(videoId); // its answer carries loudnessDb
    this.applyLevel(el, false);
    el.src = streamUrl(downloadedId ?? videoId); // a downloaded copy of the same recording plays from the device
  }

  private factor(el: HTMLAudioElement): number {
    return this.levelFactor.get(el) ?? 1;
  }

  private applyVolume(): void {
    const v = usePlayerStore.getState().volume;
    if (this.fade) return; // the ramp owns volume until it ends
    for (const el of [this.primary, this.secondary]) {
      if (!el) continue;
      try {
        el.volume = v * this.factor(el);
      } catch {
        /* iOS: read-only */
      }
    }
  }

  private applySeek(position: number): void {
    const s = this.session;
    if (!s.item || this.resolvingToken !== null) {
      // Nothing loaded yet (track restored from the last launch, or a resolve-on-play match still resolving):
      // remember the spot, show it, and start there once the track loads.
      const cur = usePlayerStore.getState().current;
      if (!cur) return;
      const dur = s.item ? s.duration : cur.track.segmentEnd != null ? cur.track.segmentEnd - (cur.track.segmentStart ?? 0) : cur.track.duration;
      const pos = clamp(position, 0, Math.max(0, dur));
      this.restorePosition = { uid: cur.uid, position: pos };
      setProgress({ position: pos });
      return;
    }
    const target = s.start + clamp(position, 0, Math.max(0, s.duration));
    const el = this.el;
    this.handoff = null;
    this.gaplessPending = null;
    s.userSeeked = true;
    s.advanced = false;
    s.progressAt = performance.now();
    this.clearEndTimer();
    if (el.readyState > 0) {
      try {
        el.currentTime = target;
      } catch {
        this.pendingSeek.set(el, target);
      }
    } else {
      this.pendingSeek.set(el, target);
    }
    s.lastTime = target;
    setProgress({ position: clamp(target - s.start, 0, s.duration) });
    if (usePlayerStore.getState().playing && el.paused) this.play(el);
  }

  // ----- element events -----

  private onMetadata(el: HTMLAudioElement): void {
    const pending = this.pendingSeek.get(el);
    if (pending !== undefined) {
      this.pendingSeek.delete(el);
      try {
        el.currentTime = pending;
      } catch {
        /* ignore */
      }
    }
    if (el === this.el) this.syncDuration();
  }

  private syncDuration(): void {
    const s = this.session;
    if (!s.item) return;
    if (s.end !== null) return;
    // The media duration, unless it overstates the track's own length (see endGuard).
    const duration = effectiveDuration(s.item.track.duration, this.el.duration);
    if (duration > 0) {
      s.duration = duration;
      setProgress({ duration });
    }
  }

  private syncBuffered(): void {
    const el = this.el;
    const s = this.session;
    const b = el.buffered;
    let end = 0;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= el.currentTime + 0.5 && b.end(i) >= end) end = b.end(i);
    }
    setProgress({ buffered: clamp(end - s.start, 0, s.duration || end) });
  }

  private onPlaying(el: HTMLAudioElement): void {
    if (el !== this.el) return;
    this.stopSilence();
    this.clearStall();
    usePlayerStore.getState().setStatus('playing');
    this.startFrameLoop();
    if (!this.session.started && this.session.item) {
      this.session.started = true;
      this.prepareUpcoming(this.session.item.track);
    }
  }

  private onPause(el: HTMLAudioElement): void {
    // A pause queued by resolveThenLoad arrives after expectPause is reset; it is not the user's.
    // During a gapless handoff iOS may pause the outgoing element as the next one starts.
    if (el !== this.el || this.expectPause || el.ended || this.resolvingToken !== null || this.gaplessPending) return;
    // Paused from outside (headset, OS, lock screen): reflect it in the store.
    const s = usePlayerStore.getState();
    if (s.playing) usePlayerStore.setState({ playing: false });
    usePlayerStore.getState().setStatus('paused');
    this.reportResume();
  }

  private onWaiting(): void {
    if (!usePlayerStore.getState().playing) return;
    usePlayerStore.getState().setStatus('buffering');
    this.armStall();
  }

  private onCanPlay(): void {
    const s = usePlayerStore.getState();
    if (!s.playing && this.session.item) s.setStatus('paused');
  }

  private onTimeUpdate(el: HTMLAudioElement): void {
    const s = this.session;
    if (!s.item || this.resolvingToken !== null) return;
    const t = el.currentTime;
    const delta = t - s.lastTime;
    if (delta > 0 && delta < 1.5) s.playedSec += delta;
    if (t > s.maxTime) s.maxTime = t;
    s.lastTime = t;
    if (delta > 0) {
      s.progressAt = performance.now();
      this.clearStall();
      if (!el.paused) usePlayerStore.getState().setStatus('playing');
    }
    if (s.playedSec >= 2 && this.failures > 0) this.failures = 0;
    if (s.playedSec >= HISTORY_SECONDS) this.postHistory();
    this.publishPosition(el);
    this.syncBuffered();
    this.checkSegment(el);
    this.checkOverrun(el);
    this.maybeCrossfade(el);
    this.maybeGapless(el);
  }

  private onEnded(): void {
    const s = this.session;
    if (!s.item || s.advanced) return;
    s.advanced = true;
    this.postHistory(true);
    this.clearResume(s.item.track);
    usePlayerStore.getState().next(true);
  }

  private onError(el: HTMLAudioElement): void {
    if (el !== this.el || !el.error || !this.session.item) return;
    if (el.error.code === MediaError.MEDIA_ERR_ABORTED) return;
    this.fail();
  }

  // ----- position, segments -----

  private publishPosition(el: HTMLAudioElement): void {
    const s = this.session;
    const rel = clamp(el.currentTime - s.start, 0, s.duration || Number.MAX_VALUE);
    if (Math.abs(rel - useProgress.getState().position) < 0.01) return;
    setProgress({ position: rel });
  }

  /**
   * Segment-relative position read from the element right now, for per-frame UI (synced lyrics).
   * The store's position only moves every ~250 ms. Falls back to it while nothing is loaded, an
   * import is resolving, or a seek is still waiting for the element to load.
   */
  livePosition(): number {
    const s = this.session;
    const el = this.el;
    if (!s.item || this.resolvingToken !== null || this.pendingSeek.has(el)) return useProgress.getState().position;
    return clamp(el.currentTime - s.start, 0, s.duration || Number.MAX_VALUE);
  }

  private startFrameLoop(): void {
    if (this.raf !== 0) return;
    // Coarse timer, not rAF: per-frame store writes forced a style recalc 60x/s for a bar that moves ~2 px/s.
    // checkSegment keeps its own precise end timer for the last 1.25 s.
    const tick = () => {
      const el = this.el;
      if (!this.session.item || el.paused) {
        window.clearInterval(this.raf);
        this.raf = 0;
        return;
      }
      this.publishPosition(el);
      this.checkSegment(el);
      this.checkOverrun(el);
      this.maybeGapless(el);
      this.savePosition();
    };
    this.raf = window.setInterval(tick, PUBLISH_MS);
  }

  private checkSegment(el: HTMLAudioElement): void {
    const s = this.session;
    if (!s.item || s.end === null || s.advanced) return;
    const remaining = s.end - el.currentTime;
    if (remaining <= 0.04) {
      this.advanceSegment();
    } else if (remaining < 1.25 && this.endTimer === undefined && !el.paused) {
      const token = s.token;
      this.endTimer = window.setTimeout(
        () => {
          this.endTimer = undefined;
          if (token === this.session.token && !this.el.paused) this.advanceSegment();
        },
        Math.max(0, (remaining - 0.03) * 1000),
      );
    }
  }

  private advanceSegment(): void {
    const s = this.session;
    if (!s.item || s.advanced || s.end === null) return;
    s.advanced = true;
    this.clearEndTimer();
    this.postHistory(true);
    this.clearResume(s.item.track);
    this.handoff = { videoId: s.item.track.videoId, end: s.end };
    usePlayerStore.getState().next(true);
  }

  /**
   * Whole-file tracks: advance when playback runs past the known end or sits stuck at it without
   * the element's `ended` event (a media duration that overstates the audio plays on in silence).
   */
  private checkOverrun(el: HTMLAudioElement): void {
    const s = this.session;
    if (!s.item || s.end !== null || s.advanced || el.paused || this.resolvingToken !== null) return;
    if (!usePlayerStore.getState().playing) return;
    if (pastEnd(el.currentTime - s.start, s.item.track.duration, el.duration, performance.now() - s.progressAt)) this.onEnded();
  }

  // ----- crossfade -----

  private maybeCrossfade(el: HTMLAudioElement): void {
    const store = usePlayerStore.getState();
    const cf = store.crossfadeSeconds;
    const s = this.session;
    if (cf <= 0 || this.crossfadeSuppressed || this.fade || !s.item || s.advanced || !store.playing || !crossfadeAvailable()) return;
    const mediaEnd = s.end ?? effectiveDuration(s.item.track.duration, el.duration);
    const remaining = mediaEnd - el.currentTime;
    if (remaining <= 0.5 || remaining > cf) return;
    const next = store.peekNext();
    if (!next || isResolveOnPlay(next.track) || next.track.videoId === s.item.track.videoId || store.repeat === 'one') return;

    const other = this.otherEl();
    if (this.preload?.el === other) this.preload = null;
    if (this.silent === other) this.silent = null;
    const track = next.track;
    try {
      other.volume = 0;
    } catch {
      return;
    }
    this.pendingSeek.delete(other);
    if ((track.segmentStart ?? 0) > 0) this.pendingSeek.set(other, track.segmentStart ?? 0);
    this.setSource(other, track.videoId, downloadedIdFor(track));
    this.play(other);

    s.advanced = true;
    this.postHistory(true);
    this.clearResume(s.item.track);
    const from = this.el;
    this.el = other;
    this.crossfadeUid = next.uid;
    const durationMs = Math.max(300, remaining * 1000);
    const fade: Fade = {
      from,
      to: other,
      startedAt: performance.now(),
      durationMs,
      timer: window.setInterval(() => this.stepFade(), 50),
    };
    this.fade = fade;
    usePlayerStore.getState().next(true);
  }

  private stepFade(): void {
    const f = this.fade;
    if (!f) return;
    const t = clamp((performance.now() - f.startedAt) / f.durationMs, 0, 1);
    const vol = usePlayerStore.getState().volume;
    try {
      f.from.volume = vol * this.factor(f.from) * Math.cos((t * Math.PI) / 2);
      f.to.volume = vol * this.factor(f.to) * Math.sin((t * Math.PI) / 2);
    } catch {
      /* ignore */
    }
    if (t >= 1) this.finishFade();
  }

  private finishFade(): void {
    const f = this.fade;
    if (!f) return;
    window.clearInterval(f.timer);
    this.fade = null;
    this.pauseEl(f.from);
    this.applyVolume();
  }

  /** Ramp volume to silence over `ms`, then pause. For the sleep timer. */
  fadeOut(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const el = this.el;
      const from = el.volume;
      const t0 = performance.now();
      const step = window.setInterval(() => {
        const t = clamp((performance.now() - t0) / Math.max(1, ms), 0, 1);
        try {
          el.volume = from * (1 - t);
        } catch {
          /* ignore */
        }
        if (t >= 1) {
          window.clearInterval(step);
          usePlayerStore.getState().pause();
          this.applyVolume();
          resolve();
        }
      }, 50);
    });
  }


  // ----- gapless handoff and keep-alive -----

  /** The element not currently playing the track. */
  private otherEl(): HTMLAudioElement {
    return this.el === this.primary ? (this.secondary ??= this.createElement()) : this.primary;
  }

  /** Loop silence on `el`. Its events are ignored: every handler skips elements other than `this.el`. */
  private playSilence(el: HTMLAudioElement): Promise<boolean> {
    if (this.preload?.el === el) this.preload = null;
    this.loadedVideo.delete(el);
    this.pendingSeek.delete(el);
    el.loop = true;
    el.src = silentWav();
    return el.play().then(
      () => true,
      () => false,
    );
  }

  /**
   * Start the idle element once inside a user gesture (with silence) so a later gapless handoff
   * may play() it without one, as iOS Safari requires per element.
   */
  private unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    const other = this.otherEl();
    if (other === this.silent || this.loadedVideo.has(other)) return;
    void this.playSilence(other).then((ok) => {
      if (!ok) this.unlocked = false;
      if (other !== this.el && other !== this.silent && !this.loadedVideo.has(other)) this.pauseEl(other);
    });
  }

  /**
   * About to load a new source while audio plays: loop silence on the idle element until the new
   * track starts, so the output never goes quiet (iOS/CarPlay mutes the start of audio after a gap).
   */
  private keepAlive(): void {
    const el = this.el;
    if (!usePlayerStore.getState().playing || this.fade || (el.paused && !el.ended)) return;
    const other = this.otherEl();
    if (this.silent === other) return;
    this.stopSilence();
    this.silent = other;
    void this.playSilence(other);
  }

  private stopSilence(): void {
    const el = this.silent;
    if (!el) return;
    this.silent = null;
    if (el !== this.el) this.pauseEl(el);
  }

  private dropPreload(): void {
    const pre = this.preload;
    if (!pre) return;
    this.preload = null;
    if (pre.el === this.el || pre.el === this.silent) return;
    this.loadedVideo.delete(pre.el);
    pre.el.removeAttribute('src');
    pre.el.load();
  }

  /** Crossfade off: load the next track ahead of time and start it just before this one ends. */
  private maybeGapless(el: HTMLAudioElement): void {
    const store = usePlayerStore.getState();
    const s = this.session;
    if (store.crossfadeSeconds > 0 && crossfadeAvailable()) return;
    if (this.crossfadeSuppressed || this.fade || this.gaplessPending || !s.item || s.advanced || this.gaplessOff === s.token) return;
    if (!store.playing || el.paused || el !== this.el || this.resolvingToken !== null) return;
    const remaining = (s.end ?? effectiveDuration(s.item.track.duration, el.duration)) - el.currentTime;
    const step = gaplessStep(remaining);
    if (step.kind === 'none') return;
    const next = store.peekNext();
    // Repeat-one replays the same entry; adjacent segments of one video already continue in place.
    if (!next || next.uid === s.item.uid || next.track.videoId === s.item.track.videoId || isResolveOnPlay(next.track)) {
      this.dropPreload();
      return;
    }
    const pre = this.preload;
    if (pre?.el.error) {
      this.dropPreload();
      this.gaplessOff = s.token;
      return;
    }
    if (pre && (pre.uid !== next.uid || pre.videoId !== next.track.videoId)) this.dropPreload();
    if (!this.preload) {
      const other = this.otherEl();
      if (this.silent === other) this.stopSilence();
      const track = next.track;
      this.pendingSeek.delete(other);
      if ((track.segmentStart ?? 0) > 0) this.pendingSeek.set(other, track.segmentStart ?? 0);
      this.setSource(other, track.videoId, downloadedIdFor(track));
      this.applyVolume();
      this.preload = { el: other, uid: next.uid, videoId: track.videoId };
    }
    if (step.kind === 'schedule' && this.gaplessTimer === undefined) {
      const token = s.token;
      this.gaplessTimer = window.setTimeout(() => {
        this.gaplessTimer = undefined;
        if (token === this.session.token) this.maybeGapless(this.el);
      }, step.inMs);
    } else if (step.kind === 'start') {
      this.startGapless(next);
    }
  }

  private startGapless(next: QueueItem): void {
    const pre = this.preload;
    if (!pre) return;
    const s = this.session;
    const from = this.el;
    const to = pre.el;
    const pending = {};
    this.gaplessPending = pending;
    eqBeforePlay();
    to.play().then(
      () => {
        if (this.gaplessPending !== pending) {
          if (to === this.el) return;
          this.pauseEl(to);
          if (this.preload === pre) to.currentTime = next.track.segmentStart ?? 0; // still preloaded: rewind
          return;
        }
        this.gaplessPending = null;
        if (this.preload === pre) this.preload = null;
        if (!s.item || s.advanced || s.token !== this.session.token || usePlayerStore.getState().peekNext()?.uid !== next.uid) {
          this.pauseEl(to);
          return;
        }
        s.advanced = true;
        this.postHistory(true);
        this.clearResume(s.item.track);
        const remaining = (s.end ?? effectiveDuration(s.item.track.duration, from.duration)) - from.currentTime;
        this.el = to;
        this.crossfadeUid = next.uid;
        usePlayerStore.getState().next(true);
        usePlayerStore.getState().setStatus('playing');
        // The old element plays out its last moment; a segment stops at its end, before the next one's audio.
        window.setTimeout(
          () => {
            if (from !== this.el && from !== this.silent) this.pauseEl(from);
          },
          Math.max(0, remaining * 1000 + (s.end === null ? 150 : -20)),
        );
      },
      () => {
        // Refused (iOS without a gesture) or failed: the track ends and advances the normal way.
        if (this.gaplessPending !== pending) return;
        this.gaplessPending = null;
        this.gaplessOff = s.token;
        if (this.preload === pre) this.dropPreload();
      },
    );
  }

  // ----- failures -----

  private armStall(): void {
    this.clearStall();
    const token = this.session.token;
    const at = this.el.currentTime;
    this.stallTimer = window.setTimeout(() => {
      if (token !== this.session.token || !usePlayerStore.getState().playing) return;
      if (this.el.currentTime === at || this.el.readyState < 3) this.fail();
    }, STALL_MS);
  }

  private clearStall(): void {
    window.clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
  }

  private fail(): void {
    const item = this.session.item;
    if (!item) return;
    this.clearTimers();
    if (isOffline() && !downloadedIdFor(item.track)) {
      // Offline and not downloaded: the downloads layer already told the user; just stop quietly.
      this.pauseEl(this.el);
      usePlayerStore.setState({ playing: false, status: 'paused' });
      return;
    }
    this.session.advanced = true;
    toast(`Couldn't play ${item.track.title} — skipped`);
    this.failures += 1;
    if (this.failures >= MAX_CONSECUTIVE_FAILURES) {
      this.failures = 0;
      this.pauseEl(this.el);
      usePlayerStore.setState({ playing: false, status: 'paused' });
      return;
    }
    usePlayerStore.getState().next(false);
  }

  // ----- reporting -----

  private postHistory(ended = false): void {
    const s = this.session;
    if (!s.item || s.historyPosted) return;
    if (!ended && s.playedSec < HISTORY_SECONDS) return;
    if (ended && s.playedSec < 1) return;
    s.historyPosted = true;
    const position = clamp(s.lastTime - s.start, 0, s.duration || Number.MAX_VALUE);
    const ctx = usePlayerStore.getState().context;
    api
      .post('/api/history', { track: s.item.track, position, contextRoute: ctx?.route ?? null, contextLabel: ctx?.label ?? null })
      .catch(() => undefined);
  }

  private startResume(track: Track): void {
    if (track.duration <= RESUME_MIN_DURATION) return;
    const token = this.session.token;
    api
      .get<{ position: number | null }>(`/api/resume/${encodeURIComponent(track.id)}`)
      .then((r) => {
        const s = this.session;
        if (token !== s.token || s.userSeeked || r.position === null) return;
        if (r.position > 5 && r.position < s.duration - 10 && this.el.currentTime - s.start < 5) {
          usePlayerStore.getState().seek(r.position);
          this.session.userSeeked = false;
        }
      })
      .catch(() => undefined);
    this.resumeTimer = window.setInterval(() => {
      if (usePlayerStore.getState().playing) this.reportResume();
    }, RESUME_INTERVAL_MS);
  }

  private reportResume(): void {
    const s = this.session;
    if (!s.item || s.item.track.duration <= RESUME_MIN_DURATION || s.advanced) return;
    const position = Math.round(clamp(this.el.currentTime - s.start, 0, s.duration));
    api.put(`/api/resume/${encodeURIComponent(s.item.track.id)}`, { position }).catch(() => undefined);
  }

  private clearResume(track: Track): void {
    if (track.duration <= RESUME_MIN_DURATION) return;
    api.put(`/api/resume/${encodeURIComponent(track.id)}`, { position: 0 }).catch(() => undefined);
  }

  /** Resolve the next tracks' streams ahead of time, once the current track has started. */
  private prepareUpcoming(current: Track): void {
    if (!this.session.started) return;
    for (const item of usePlayerStore.getState().getUpcoming(2)) {
      if (isResolveOnPlay(item.track)) {
        // Swap the match into the queue now: Up Next shows its artwork and the stream gets prepared.
        resolveTrack(item.track.videoId)
          .then((match) => match && usePlayerStore.getState().replaceTrack(item.uid, match))
          .catch(() => undefined);
      } else if (item.track.videoId !== current.videoId) prepareStream(item.track.videoId);
    }
  }

  private clearEndTimer(): void {
    window.clearTimeout(this.endTimer);
    this.endTimer = undefined;
    window.clearTimeout(this.gaplessTimer);
    this.gaplessTimer = undefined;
  }

  private clearTimers(): void {
    this.clearStall();
    this.clearEndTimer();
    window.clearInterval(this.resumeTimer);
    this.resumeTimer = undefined;
  }
}

const prepared = new Map<string, number>();
/** videoId -> loudness in dB over YouTube's target, from /prepare (null = unknown, no leveling). */
const loudness = new Map<string, number | null>();
let onLoudness: ((videoId: string) => void) | null = null;

/**
 * Ask the server to resolve a stream URL ahead of playback; deduped per video for PREPARE_TTL_MS.
 * The answer's loudness is kept for volume leveling.
 */
export function prepareStream(videoId: string): void {
  if (isResolveOnPlayId(videoId)) {
    // Pre-resolve the track (the engine swaps it in when it plays), then warm the match's stream.
    resolveTrack(videoId)
      .then((match) => match && prepareStream(match.videoId))
      .catch(() => undefined);
    return;
  }
  const now = Date.now();
  const at = prepared.get(videoId);
  if (at !== undefined && now - at < PREPARE_TTL_MS) return;
  prepared.set(videoId, now);
  api
    .post<{ loudnessDb?: number | null }>(`/api/stream/${encodeURIComponent(videoId)}/prepare`)
    .then((r) => {
      const known = loudness.has(videoId);
      loudness.set(videoId, typeof r.loudnessDb === 'number' ? r.loudnessDb : null);
      if (!known) onLoudness?.(videoId);
    })
    .catch(() => prepared.delete(videoId));
}

let instance: Engine | null = null;

/** The singleton engine; creates the <audio> element on first use. */
export function getEngine(): Engine {
  instance ??= new Engine();
  return instance;
}

export type { Engine };
