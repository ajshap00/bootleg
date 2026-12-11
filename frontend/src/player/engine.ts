import { api } from '../api/client';
import type { Track } from '../api/types';
import { toast } from '../ui/toast';
import { isOffline } from '../api/connectivity';
import { downloadedIdFor } from '../features/downloads/store';
import { effectiveDuration, pastEnd } from './endGuard';
import { eqAfterPause, eqBeforePlay, isIOS, registerEqElement, setElementLevel, setEqCaptureListener, setEqStuckListener } from './eq';
import { gaplessLead, gaplessStep, keepMuted, silentWav } from './gapless';
import { isDeadSource, isInterruption, isStalledAfterResume, lateInterruptionAt, reconcile, shouldAutoResume, stallAction, RESUME_STALL_MS, STALL_RELOAD_MS } from './interruption';
import { recordPlay, startHistoryOutbox } from './history';
import { ListenClock, isContinuation, parseSavedPlay, replacedReason, streamThreshold } from './listen';
import type { EndReason, SavedPlay } from './listen';
import { levelGainDb, sliderGain, volumeFactor } from './leveling';
import { setProgress, useProgress } from './progress';
import { createLimiter } from './limit';
import { isResolveOnPlay, isResolveOnPlayId, resolveTrack } from './resolveOnPlay';
import { withResolvedAudio } from './resolvedTrack';
import { usePlayerStore } from './store';
import type { QueueItem } from './store';

// A cold resolve is ~1 s, but the server's fallback path waits out a pre-roll ad (up to ~20 s).
const STALL_MS = 30_000;
const RESUME_MIN_DURATION = 600;
const RESUME_INTERVAL_MS = 10_000;
const PREPARE_TTL_MS = 20 * 60_000;
/** Upcoming queue entries whose streams are prepared ahead of time. */
const PREPARE_UPCOMING = 5;
const MAX_CONSECUTIVE_FAILURES = 5;
/** Position publish rate. A bar moves about 2 px/s, so 4 Hz is indistinguishable from per-frame. */
const PUBLISH_MS = 250;
export const POSITION_KEY = 'bootleg-player-position';
/** A killed app (swiped away) loses at most this much of the saved position. */
const POSITION_SAVE_MS = 1_000;

/** Safari 17+: tells iOS this page plays music (not effects), so it gets a playback audio session. */
type AudioSessionNavigator = Navigator & { audioSession?: EventTarget & { type: string; state?: string } };
const audioSession = (): AudioSessionNavigator['audioSession'] =>
  typeof navigator === 'undefined' ? undefined : (navigator as AudioSessionNavigator).audioSession;

/** Ask for the playback session (before the first play, and again before every play: idempotent). */
function claimPlaybackSession(): void {
  const session = audioSession();
  if (!session || session.type === 'playback') return;
  try {
    session.type = 'playback';
  } catch {
    /* unsupported value */
  }
}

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

const newPlayId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

interface Session {
  token: number;
  item: QueueItem | null;
  start: number;
  /** Segment end in media time, or null for whole-video tracks. */
  end: number | null;
  duration: number;
  /** Seconds actually listened (`listen.seconds`). */
  playedSec: number;
  listen: ListenClock;
  lastTime: number;
  /** History: the client's id for this listen (made on its first report), so later reports update its row. */
  playId: string;
  /** History: reported as a stream (once it counted). */
  historyPosted: boolean;
  /** History: the end of this listen was reported; nothing more is sent for it. */
  historyEnded: boolean;
  /** True until this session carries on a play from an earlier one (same queue item): see `carryPlay`. */
  freshPlay: boolean;
  advanced: boolean;
  userSeeked: boolean;
  maxTime: number;
  /** performance.now() when currentTime last moved forward (or the user seeked). */
  progressAt: number;
  /** The track has started playing. */
  started: boolean;
  /** Media time of the last in-place reload after a mid-track network error (one retry per spot). */
  retryAt: number | null;
  /** Playback gave up and paused on this track (too many failures, or offline): play reloads it. */
  failed: boolean;
}

const emptySession = (): Session => ({
  token: 0,
  item: null,
  start: 0,
  end: null,
  duration: 0,
  playedSec: 0,
  listen: new ListenClock(0, 0),
  lastTime: 0,
  playId: '',
  historyPosted: false,
  historyEnded: false,
  freshPlay: true,
  advanced: false,
  userSeeked: false,
  maxTime: 0,
  progressAt: 0,
  started: false,
  retryAt: null,
  failed: false,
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
  /** Sleep-timer fade multiplier on every element's volume (1 = no fade). */
  private fadeGain = 1;
  private sleepFade: Promise<void> | null = null;
  /** Next track loaded into the idle element for a gapless handoff (or a skip to it). */
  private preload: { el: HTMLAudioElement; uid: string; videoId: string } | null = null;
  /** A gapless handoff waiting for the next element's play() to settle. */
  private gaplessPending: { to: HTMLAudioElement } | null = null;
  /** Session token whose gapless handoff was refused: let it end normally. */
  private gaplessOff = -1;
  private gaplessTimer: number | undefined;
  /** Idle element playing silence (or the previous track's tail) while the current one loads. */
  private silent: HTMLAudioElement | null = null;
  /** The idle element has been started inside a user gesture (iOS needs that once per element). */
  private unlocked = false;
  /** Position restored from the previous launch, applied when the track first loads. */
  private restorePosition: { uid: string; position: number } | null = null;
  /** History: the unfinished play of the queue item restored from the last launch, continued when it loads. */
  private restoredPlay: SavedPlay | null = null;
  private failures = 0;
  private started = false;
  /** Upcoming prepares run two at a time, apart from on-screen list prefetch, so the next track never waits behind a list. */
  private prepareLimit = createLimiter(2);
  /** Queue uids with a prepare waiting or running. */
  private preparing = new Set<string>();
  /** Date.now() of a pause the OS forced (call, Siri, other audio); cleared by any user play or pause. */
  private interruptedAt: number | null = null;
  private resumeCheckTimer: number | undefined;
  /** The output route was lost since the last play: a start the OS makes by itself is stopped again. */
  private holdPaused = false;
  /** iPhone app: the native shell reported an interruption (call, Siri) that has not ended yet. */
  private nativeInterrupted = false;
  /** Date.now() of the last pause from outside, cleared by any play or pause since (see lateInterruptionAt). */
  private outsidePauseAt: number | null = null;
  /** The pause being applied came from outside (OS, lost route), not from the user. */
  private outsidePause = false;
  /** Token of a load waiting for its resolve-on-play track to resolve; the element is idle meanwhile. */
  private resolvingToken: number | null = null;
  /** Called when the browser refuses play() without a user gesture (Connect shows "Tap to play here"). */
  onAutoplayBlocked: (() => void) | null = null;

  constructor() {
    this.primary = this.createElement();
    this.el = this.primary;
    setEqCaptureListener(() => this.refreshLevels(false));
    setEqStuckListener(() => this.onGraphStuck());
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
    on('durationchange', (el) => this.isCurrent(el) && this.syncDuration());
    on('progress', (el) => this.isCurrent(el) && this.syncBuffered());
    on('playing', (el) => this.onPlaying(el));
    on('pause', (el) => this.onPause(el));
    on('waiting', (el) => this.isCurrent(el) && this.onWaiting());
    on('canplay', (el) => this.isCurrent(el) && this.onCanPlay());
    on('timeupdate', (el) => this.isCurrent(el) && this.onTimeUpdate(el));
    on('seeking', (el) => this.isCurrent(el) && this.clearEndTimer());
    on('ended', (el) => this.isCurrent(el) && this.onEnded());
    on('error', (el) => this.onError(el));
    registerEqElement(a);
    return a;
  }

  /** `el` is playing the current track (not silence held while a resolve-on-play track resolves). */
  private isCurrent(el: HTMLAudioElement): boolean {
    return el === this.el && this.resolvingToken === null;
  }

  /** For the Media Session: `target` is the element playing the current track. */
  isCurrentElement(target: EventTarget | null): boolean {
    return target instanceof HTMLAudioElement && this.isCurrent(target);
  }

  /**
   * The only way an element starts: unmuted first, so nothing ever plays muted (see `syncMuted`).
   * Callers run eqBeforePlay themselves.
   */
  private startEl(el: HTMLAudioElement): Promise<void> {
    claimPlaybackSession();
    el.muted = false;
    return el.play();
  }

  /**
   * Mute every element that is idle and not the current one, unmute the rest (keepMuted). Keeps a
   * paused leftover or preloaded track from taking over Now Playing on iOS and CarPlay.
   */
  private syncMuted(): void {
    for (const el of [this.primary, this.secondary]) {
      if (el) el.muted = keepMuted({ current: el === this.el, paused: el.paused, ended: el.ended });
    }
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
    // Before the first play: a playback session keeps playing on silent mode and in the background.
    claimPlaybackSession();
    const session = audioSession();
    if (session) {
      // The only place an interruption (call, Siri) ends: the one signal that may resume by itself.
      session.addEventListener('statechange', () => {
        if (audioSession()?.state !== 'interrupted') this.onReturn(true);
      });
    }
    // iPhone app: the native shell reports a lost output route (CarPlay unplugged, headphones
    // pulled out). That is always a pause the user did not undo: stop for good, never resume.
    window.addEventListener('bootleg-route-lost', () => this.onRouteLost());
    // iPhone app: the native shell reports interruptions (WKWebView may not have navigator.audioSession).
    window.addEventListener('bootleg-interruption-began', () => this.onNativeInterruptionBegan());
    window.addEventListener('bootleg-interruption-ended', (e) => {
      const detail = (e as CustomEvent<{ shouldResume?: boolean } | null>).detail;
      this.onNativeInterruptionEnded(detail?.shouldResume === true);
    });
    // Save the spot whenever the app may be killed next (swiped away from the app switcher).
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this.savePosition(true);
        this.checkpointHistory();
      } else this.onReturn(false);
    });
    window.addEventListener('pagehide', () => {
      this.savePosition(true);
      this.checkpointHistory();
    });
    // Coming back to the app only repairs a dropped source; it never starts playback.
    window.addEventListener('pageshow', () => this.onReturn(false));
    window.addEventListener('focus', () => this.onReturn(false));
    this.applyVolume();
    this.restoreLast();
    startHistoryOutbox();
  }

  /** Hold crossfade off (sleep timer end-of-track) without touching the user's setting. */
  setCrossfadeSuppressed(on: boolean): void {
    this.crossfadeSuppressed = on;
  }

  /**
   * Show the persisted last track at its saved position, paused, with its source loading there so
   * one tap plays from that spot. Resolve-on-play tracks (and offline ones not downloaded) load on play.
   */
  private restoreLast(): void {
    const cur = usePlayerStore.getState().current;
    if (!cur) return;
    const dur = cur.track.segmentEnd != null ? Math.max(0, cur.track.segmentEnd - (cur.track.segmentStart ?? 0)) : cur.track.duration;
    let position = 0;
    try {
      const saved = JSON.parse(localStorage.getItem(POSITION_KEY) ?? 'null') as { uid?: string; position?: number; play?: unknown } | null;
      if (saved?.uid === cur.uid && typeof saved.position === 'number' && saved.position > 1 && saved.position < dur - 2) {
        position = saved.position;
        this.restorePosition = { uid: cur.uid, position };
      }
      this.restoredPlay = parseSavedPlay(saved?.play, cur.uid);
    } catch {
      /* storage unavailable */
    }
    setProgress({ position, duration: dur, buffered: 0 });
    if (isResolveOnPlay(cur.track) || (isOffline() && !downloadedIdFor(cur.track))) return;
    this.el.preload = 'metadata'; // the spot and duration, not the whole stream, until play
    this.load(cur, usePlayerStore.getState().loadToken); // applies restorePosition
    usePlayerStore.getState().setStatus('paused');
  }

  private savePosition(force = false): void {
    const item = this.session.item;
    const now = performance.now();
    if (!item || (!force && now - this.lastSave < POSITION_SAVE_MS)) return;
    this.lastSave = now;
    try {
      const s = this.session;
      if (!s.playId && s.playedSec > 0) s.playId = newPlayId();
      const play: SavedPlay | undefined =
        s.playId && !s.historyEnded ? { uid: item.uid, playId: s.playId, seconds: s.playedSec, posted: s.historyPosted } : undefined;
      localStorage.setItem(POSITION_KEY, JSON.stringify({ uid: item.uid, position: Math.floor(useProgress.getState().position), play }));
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
    if (isOffline() && !downloadedIdFor(item.track)) return this.skipNotDownloaded(item);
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

    const carried = this.takePlay(item);
    this.session = {
      ...emptySession(),
      token,
      item,
      start,
      end,
      duration: end !== null ? Math.max(0, end - start) : track.duration,
      listen: new ListenClock(start, Date.now()),
      lastTime: start,
      maxTime: start,
    };
    this.carryPlay(carried);
    setProgress({ position: 0, duration: this.session.duration, buffered: 0 });

    const el = this.el;
    const playing = usePlayerStore.getState().playing;
    if (!playing) this.stopSilence();
    const continuing = prevHandoff?.videoId === track.videoId && Math.abs(start - prevHandoff.end) < 2;

    const pre = this.preload;
    if (adopt) {
      // Crossfade or a gapless handoff already started this element on the right source.
      // Its metadata arrived while it was not this.el, so take its duration now.
      this.session.started = true;
      this.syncDuration();
    } else if (playing && this.unlocked && pre && pre.uid === item.uid && this.loadedVideo.get(pre.el) === track.videoId && !pre.el.error) {
      // Skipped to the preloaded next track: play its buffered element; the old one plays until it starts.
      this.preload = null;
      this.stopSilence();
      this.el = pre.el;
      this.syncDuration(); // its metadata arrived while it was the idle element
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
    } else if (this.loadedVideo.get(el) === track.videoId && el.readyState > 0 && !el.error) {
      // Source already loaded: no stream start to protect. (An element in error state never plays again.)
      this.session.started = true;
      this.syncDuration();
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
    this.syncMuted(); // a skip to the preloaded track can leave the old one paused on its source
    this.startResume(track);
    this.prepareUpcoming(track);
    if (this.raf === 0 && playing) this.startFrameLoop();
  }

  /** Resolve-on-play tracks have no audio: fold in the server's playable match (same track id), then load that. */
  private resolveThenLoad(item: QueueItem, token: number): void {
    // Offline: a downloaded album keeps its catalog ids, and the SW serves /api/stream/<that id>
    // (a match resolved earlier this session was never downloaded under its own id).
    if (isOffline()) return this.load(item, token, true);
    this.gaplessPending = null;
    this.finishFade();
    this.clearTimers();
    this.handoff = null;
    this.resolvingToken = token;
    // iOS allows play() only inside the tap: start silence on the element now, inside it, and swap
    // in the match's source once it resolves (an element that is playing may change source freely).
    if (usePlayerStore.getState().playing) this.holdForResolve();
    else this.pauseEl(this.el);
    const carried = this.takePlay(item);
    this.session = { ...emptySession(), token, item, duration: item.track.duration };
    this.carryPlay(carried);
    setProgress({ position: 0, duration: item.track.duration, buffered: 0 });
    usePlayerStore.getState().setStatus('loading');
    const stillWanted = () => this.resolvingToken === token && this.session.token === token;
    resolveTrack(item.track.videoId)
      .then((match) => {
        if (!stillWanted()) return;
        if (!match) return this.skipUnresolved(item, `Couldn't find ${item.track.title} to play`);
        const store = usePlayerStore.getState();
        const track = withResolvedAudio(item.track, match);
        store.replaceTrack(item.uid, track);
        this.load({ ...item, track }, token);
      })
      .catch(() => {
        if (!stillWanted()) return;
        if (isOffline()) this.load(item, token, true); // went offline while resolving
        else this.skipUnresolved(item, `Couldn't play ${item.track.title} — skipped`);
      });
  }

  /**
   * Offline, a track that is not on the device cannot play: say so, and while playing move on to
   * the next downloaded entry; else stay paused on it (a later tap, back online, plays it).
   */
  private skipNotDownloaded(item: QueueItem): void {
    this.crossfadeUid = null;
    this.gaplessPending = null;
    this.finishFade();
    this.clearTimers();
    this.handoff = null;
    this.endHistory(replacedReason(this.session.listen, Date.now()));
    this.session = emptySession();
    setProgress({ position: 0, duration: item.track.duration, buffered: 0 });
    const store = usePlayerStore.getState();
    const next = store.playing ? store.getUpcoming(Infinity).find((i) => downloadedIdFor(i.track)) : undefined;
    toast(next ? `Not downloaded — you're offline. Skipped ${item.track.title}` : "Not downloaded — you're offline", {
      group: 'offline-not-downloaded',
    });
    // Moving on: the next load takes over the output (iOS keeps the audio session alive meanwhile).
    if (next) return store.playItem(next.uid);
    this.stopSilence();
    this.silenceAll();
    usePlayerStore.setState({ playing: false, status: 'paused' });
  }

  /** Loop silence on the current element while a resolve-on-play track resolves. */
  private holdForResolve(): void {
    this.stopSilence();
    eqBeforePlay();
    this.unlock();
    void this.playSilence(this.el);
  }

  private skipUnresolved(item: QueueItem, message: string): void {
    this.resolvingToken = null;
    // Nothing loaded for this item: a later play retries the resolve instead of resuming the old source.
    this.session = emptySession();
    toast(message);
    this.failures += 1;
    if (this.failures >= MAX_CONSECUTIVE_FAILURES || isOffline()) {
      this.failures = 0;
      this.stopSilence();
      this.pauseEl(this.el); // the silence held while resolving
      usePlayerStore.setState({ playing: false, status: 'paused' });
      return;
    }
    // The held silence keeps the output alive until the next track's load replaces it.
    // Paused (a restored or adopted track resolving on its own): stay paused; play retries the resolve.
    const st = usePlayerStore.getState();
    if (st.playing && st.current?.uid === item.uid) st.next(false);
    else if (!st.playing) st.setStatus('paused'); // resolveThenLoad showed 'loading'
    if (!usePlayerStore.getState().playing && this.resolvingToken === null) this.pauseEl(this.el);
  }

  private stopAll(): void {
    this.resolvingToken = null;
    this.gaplessPending = null;
    this.finishFade();
    this.clearTimers();
    this.stopSilence();
    this.pauseEl(this.el);
    this.endHistory('stopped');
    this.session = emptySession();
    setProgress({ position: 0, duration: 0, buffered: 0 });
    usePlayerStore.getState().setStatus('idle');
  }

  private play(el: HTMLAudioElement): void {
    const token = this.session.token;
    el.preload = 'auto';
    eqBeforePlay();
    this.unlock();
    const p = this.startEl(el);
    p?.catch((err: unknown) => {
      if (!(err instanceof DOMException)) return;
      if (err.name === 'AbortError') return;
      // A refusal from an older load (or a crossfade's outgoing element) must not pause the current one.
      if (token !== this.session.token || el !== this.el) return;
      if (err.name === 'NotAllowedError') {
        // Autoplay policy: wait for a user gesture instead of skipping.
        usePlayerStore.setState({ playing: false, status: 'paused' });
        this.onAutoplayBlocked?.();
        return;
      }
      this.fail();
    });
  }

  private pauseEl(el: HTMLAudioElement): void {
    this.expectPause = true;
    el.pause();
    this.expectPause = false;
    this.syncMuted();
  }

  private applyPlaying(playing: boolean): void {
    // The user (or the app for them) decided: an earlier interruption no longer resumes by itself.
    this.interruptedAt = null;
    this.outsidePauseAt = null;
    this.clearResumeCheck();
    if (playing) {
      this.holdPaused = false;
      this.nativeInterrupted = false;
    }
    else {
      this.stopSilence();
      // Pause must always silence, whatever state the engine thinks it is in: every element it owns.
      this.silenceAll(!this.outsidePause);
    }
    if (this.resolvingToken !== null) {
      // load() reads `playing` once the match arrives; meanwhile only the held silence follows it.
      if (playing) this.holdForResolve();
      else this.pauseEl(this.el);
      return;
    }
    if (!this.session.item) {
      // Restored from a previous launch: nothing loaded yet, so load on first play.
      const st = usePlayerStore.getState();
      if (!playing || !st.current) return;
      this.load(st.current, st.loadToken); // applies restorePosition
      return;
    }
    if (playing) {
      if (isDeadSource(this.health()) || this.session.failed) {
        // The element errored or lost its source (or playback gave up on it): play() alone would never reload it.
        this.reloadCurrent();
        return;
      }
      this.play(this.el);
      if (this.fade) this.play(this.fade.from);
      this.armStall();
      this.armResumeCheck();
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
    const v = sliderGain(usePlayerStore.getState().volume);
    if (this.fade) return; // the ramp owns volume until it ends
    for (const el of [this.primary, this.secondary]) {
      if (!el) continue;
      try {
        el.volume = v * this.factor(el) * this.fadeGain;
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
    if (this.isCurrent(el)) this.syncDuration();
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
    if (!this.isCurrent(el)) return;
    // A start the engine did not make (WebKit resuming after a call, the OS's own play button):
    // the store follows the element, so the UI and lock screen show playing and one tap pauses.
    this.reconcile();
    if (el.paused) return; // stopped again: the output route was lost since the last play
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
    // Pause events are queued: one the engine caused (a source swap, a pause before a new play)
    // can arrive after the element was started again. It is stale; acting on it would pause the new track.
    if (this.expectPause || el.ended || !el.paused) return;
    if (this.resolvingToken !== null) {
      // The silence held while a resolve-on-play track resolves was paused from outside (lost route,
      // OS): the user's intent is now paused, or the match would start by itself when it arrives.
      // (A pause resolveThenLoad queued itself finds the store already paused.)
      if (el === this.el && usePlayerStore.getState().playing) usePlayerStore.setState({ playing: false, status: 'paused' });
      return;
    }
    const g = this.gaplessPending;
    if (g) {
      // During a gapless handoff iOS may pause the outgoing element as the next one starts.
      if (el === this.el && !g.to.paused) return;
      if (el !== this.el && el !== g.to) return;
      // Either element paused while the other is paused too: a real pause (OS, headset). Stop both.
      this.gaplessPending = null;
      this.pauseEl(g.to);
      this.pauseEl(this.el);
    } else if (el !== this.el) return;
    // Paused from outside (OS interruption, unplugged headphones): reflect it in the store, at the exact spot.
    // Pause events arrive after the fact: one the engine caused (user pause, sleep timer) finds the store
    // already paused, so it is expected and never counts as an interruption.
    const expected = !usePlayerStore.getState().playing;
    const interrupted = isInterruption({
      expected,
      audioSessionState: audioSession()?.state,
      hidden: document.hidden,
      nativeInterrupted: this.nativeInterrupted,
    });
    if (this.session.item && this.resolvingToken === null) this.publishPosition(el);
    const s = usePlayerStore.getState();
    if (s.playing) {
      this.outsidePause = true;
      usePlayerStore.setState({ playing: false }); // applyPlaying(false) clears interruptedAt
      this.outsidePause = false;
    }
    usePlayerStore.getState().setStatus('paused');
    this.reportResume();
    // A lost route (holdPaused) never resumes, whatever else reported an interruption.
    if (interrupted && !this.holdPaused) this.interruptedAt = Date.now();
    // The native `began` may still follow this pause (see onNativeInterruptionBegan).
    if (!expected) this.outsidePauseAt = Date.now();
  }

  /**
   * Pause both audio elements unconditionally. Every sound the engine makes plays on one of them
   * (the track, held silence, a crossfade's outgoing track, a gapless handoff's incoming one).
   */
  private silenceAll(userPause = true): void {
    this.gaplessPending = null;
    for (const el of [this.primary, this.secondary]) {
      if (el && !el.paused) this.pauseEl(el);
    }
    eqAfterPause(userPause);
  }

  // ----- interruptions and returning to the app -----

  private health() {
    const el = this.el;
    return { hasError: !!el.error, readyState: el.readyState, networkState: el.networkState };
  }

  /**
   * Line the store up with the current element (see `reconcile` in interruption.ts). Never starts
   * playback: a store that says playing over a paused element turns paused, as an outside pause.
   */
  private reconcile(): void {
    const el = this.el;
    const s = this.session;
    const action = reconcile({
      storePlaying: usePlayerStore.getState().playing,
      elementPlaying: !el.paused,
      // An ended element is between tracks: the next load decides.
      busy: !s.item || s.failed || el.ended || this.resolvingToken !== null || !!this.fade || !!this.gaplessPending,
      holdPaused: this.holdPaused,
    });
    if (action === 'adopt-playing') usePlayerStore.setState({ playing: true });
    else if (action === 'stop') this.pauseEl(el);
    else if (action === 'adopt-paused') this.onPause(el); // a pause whose event never arrived
  }

  /**
   * Media Session play/pause: always acts. When the store already says so but the element
   * disagrees (an event lost while the app was suspended), apply it to the elements anyway.
   */
  setPlaying(playing: boolean): void {
    const st = usePlayerStore.getState();
    if (!st.current) return;
    if (st.playing !== playing) usePlayerStore.setState({ playing });
    else if (this.session.item && this.el.paused === playing) this.applyPlaying(playing);
  }

  /**
   * The EQ graph's context will not run while the track plays (iOS after some interruptions): the
   * element plays silence. Pause at the spot instead, like a refused autoplay, so a tap (a gesture
   * that may start the context) plays with sound.
   */
  private onGraphStuck(): void {
    const el = this.el;
    if (!this.isCurrent(el) || el.paused || !usePlayerStore.getState().playing) return;
    usePlayerStore.setState({ playing: false, status: 'paused' });
    this.onAutoplayBlocked?.();
  }

  /** Media time to resume from: a seek still waiting for metadata, else the element's, else the last one seen. */
  private mediaTime(): number {
    const el = this.el;
    const pending = this.pendingSeek.get(el);
    if (pending !== undefined) return pending;
    if (el.readyState > 0 && !el.error && el.currentTime > 0) return el.currentTime;
    return this.session.lastTime;
  }

  /**
   * The app is visible or focused again, or the OS ended an interruption. Reload a source the
   * browser dropped while suspended (paused, it only re-buffers at the same spot), and resume
   * playback a recent interruption stopped. A user's own pause never resumes (applyPlaying clears it).
   */
  private onReturn(mayResume: boolean): void {
    const s = this.session;
    if (!s.item || this.resolvingToken !== null || this.fade) return;
    // The OS may have paused or started the element while the app was away: show what it does.
    this.reconcile();
    const playing = usePlayerStore.getState().playing;
    if (!playing && !s.failed && isDeadSource(this.health())) this.reloadAt(this.el, this.mediaTime());
    // Only the audio session leaving `interrupted` resumes: opening the app, focus or pageshow never do.
    if (!mayResume || playing || this.interruptedAt === null) return;
    const resume = shouldAutoResume(this.interruptedAt, Date.now());
    this.interruptedAt = null;
    if (!resume) return;
    const el = this.el;
    const token = s.token;
    eqBeforePlay();
    this.startEl(el).then(
      () => {
        if (token !== this.session.token || el !== this.el || el.paused) return;
        if (!usePlayerStore.getState().playing) usePlayerStore.setState({ playing: true });
      },
      // Needs a tap (iOS): it stays paused at the same spot, source loaded, so one tap resumes at once.
      () => undefined,
    );
  }

  /**
   * iPhone app: a call or Siri took the audio session. The pause it causes counts as an
   * interruption (isInterruption); if that pause already arrived, arm the auto-resume for it now.
   */
  private onNativeInterruptionBegan(): void {
    this.nativeInterrupted = true;
    const at = lateInterruptionAt({
      outsidePauseAt: this.outsidePauseAt,
      now: Date.now(),
      playing: usePlayerStore.getState().playing,
      pending: this.interruptedAt !== null,
      holdPaused: this.holdPaused,
    });
    if (at !== null) this.interruptedAt = at;
  }

  /**
   * iPhone app: the interruption ended. iOS says whether to resume (a call or Siri: yes; another
   * app that took the audio: no, stay paused like Apple Music). Either way repair the source. Safe
   * alongside the audio session statechange: whichever runs first uses up interruptedAt.
   */
  private onNativeInterruptionEnded(shouldResume: boolean): void {
    this.nativeInterrupted = false;
    this.outsidePauseAt = null;
    if (!shouldResume) this.interruptedAt = null;
    this.onReturn(shouldResume);
  }

  /**
   * The output route went away (native shell event). iOS pauses the element that was sounding, but
   * one still loading or the held silence may carry on, and an interruption noted for the same
   * pause must not resume later. Pause everything and make paused the user's intent.
   */
  private onRouteLost(): void {
    this.interruptedAt = null;
    this.outsidePauseAt = null;
    this.holdPaused = true; // WebKit may still resume after a call that was going on: stop that too
    this.clearResumeCheck();
    this.outsidePause = true; // the next play may come from the lock screen: keep the EQ context running
    if (usePlayerStore.getState().playing) {
      usePlayerStore.getState().pause(); // applyPlaying(false) silences every element
    } else {
      this.stopSilence();
      this.silenceAll(false);
    }
    this.outsidePause = false;
  }

  /**
   * Shortly after play from a pause: if the position has not moved and the element has no data
   * coming (the stream connection died during a long suspension), reload at the same spot instead
   * of waiting out the stall timer and skipping. One reload per spot.
   */
  private armResumeCheck(): void {
    this.clearResumeCheck();
    const s = this.session;
    const el = this.el;
    const token = s.token;
    const at = el.currentTime;
    const askedAt = performance.now();
    this.resumeCheckTimer = window.setTimeout(() => {
      if (token !== this.session.token || el !== this.el || this.resolvingToken !== null) return;
      if (!usePlayerStore.getState().playing) return;
      if (!isStalledAfterResume(this.health(), el.currentTime !== at, performance.now() - askedAt)) return;
      const pos = this.mediaTime();
      if (s.retryAt !== null && pos <= s.retryAt + 5) return;
      s.retryAt = pos;
      this.reloadAt(el, pos);
    }, RESUME_STALL_MS);
  }

  private clearResumeCheck(): void {
    window.clearTimeout(this.resumeCheckTimer);
    this.resumeCheckTimer = undefined;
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
    s.listen.tick(t, Date.now(), !el.paused);
    s.playedSec = s.listen.seconds;
    if (t > s.maxTime) s.maxTime = t;
    s.lastTime = t;
    if (delta > 0) {
      s.progressAt = performance.now();
      this.clearStall();
      if (!el.paused) usePlayerStore.getState().setStatus('playing');
    }
    if (s.playedSec >= 2 && this.failures > 0) this.failures = 0;
    if (s.playedSec >= streamThreshold(s.duration)) this.postHistory();
    this.publishPosition(el);
    this.savePosition(); // also here: in the background timeupdate keeps firing while the publish timer may not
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
    this.endHistory('finished');
    this.clearResume(s.item.track);
    usePlayerStore.getState().next(true);
  }

  private onError(el: HTMLAudioElement): void {
    const s = this.session;
    if (!this.isCurrent(el) || !el.error || !s.item) return;
    const code = el.error.code;
    if (code === MediaError.MEDIA_ERR_ABORTED) return;
    // Mid-track the source is known good: a dropped connection (or a stream cut short) gets one
    // reload at the same spot before the track is given up on.
    const at = Math.max(el.currentTime || 0, s.lastTime);
    const midTrack = at > s.start + 1;
    const retriable = code === MediaError.MEDIA_ERR_NETWORK || code === MediaError.MEDIA_ERR_DECODE;
    if (retriable && midTrack && (s.retryAt === null || at > s.retryAt + 5)) {
      s.retryAt = at;
      this.reloadAt(el, at);
      return;
    }
    this.fail();
  }

  /** Re-set `el`'s source and resume at media time `at`. */
  private reloadAt(el: HTMLAudioElement, at: number): void {
    const item = this.session.item;
    if (!item) return;
    this.clearEndTimer();
    this.pendingSeek.set(el, at);
    this.setSource(el, item.track.videoId, downloadedIdFor(item.track));
    this.applyVolume();
    this.session.lastTime = at;
    if (usePlayerStore.getState().playing) {
      usePlayerStore.getState().setStatus('buffering');
      this.play(el);
      this.armStall(true);
    }
  }

  /** Play pressed on a track whose element errored or that playback gave up on: load it afresh where it was. */
  private reloadCurrent(): void {
    const s = this.session;
    if (!s.item) return;
    const position = clamp(Math.max(this.el.currentTime || 0, s.lastTime) - s.start, 0, s.duration || Number.MAX_VALUE);
    this.failures = 0;
    this.loadedVideo.delete(this.el); // force a fresh source in load()
    this.restorePosition = position > 1 ? { uid: s.item.uid, position } : null;
    this.load(s.item, s.token);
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
      if (this.resolvingToken !== null) return; // el is looping silence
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
    this.endHistory('finished');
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
    if (cf <= 0 || this.crossfadeSuppressed || this.sleepFade || this.fade || !s.item || s.advanced || !store.playing || !crossfadeAvailable()) return;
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
    this.endHistory('finished');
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
    const vol = sliderGain(usePlayerStore.getState().volume);
    try {
      f.from.volume = vol * this.fadeGain * this.factor(f.from) * Math.cos((t * Math.PI) / 2);
      f.to.volume = vol * this.fadeGain * this.factor(f.to) * Math.sin((t * Math.PI) / 2);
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
  /**
   * Ramp volume to silence over `ms`, then pause. For the sleep timer. The ramp is a multiplier on
   * every element, so a track change or a volume change during the fade stays faded; gapless and
   * crossfade hold off meanwhile.
   */
  fadeOut(ms: number): Promise<void> {
    this.sleepFade ??= new Promise<void>((resolve) => {
      const t0 = performance.now();
      const step = window.setInterval(() => {
        const t = clamp((performance.now() - t0) / Math.max(1, ms), 0, 1);
        this.fadeGain = sliderGain(1 - t); // same loudness curve as the slider: an even-sounding fade
        this.applyVolume(); // a running crossfade picks fadeGain up in stepFade
        if (t >= 1) {
          window.clearInterval(step);
          usePlayerStore.getState().pause();
          this.fadeGain = 1;
          this.sleepFade = null;
          this.applyVolume();
          resolve();
        }
      }, 50);
    });
    return this.sleepFade;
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
    // Unmuted: silence keeps the iOS audio session alive, and is too short to win Now Playing.
    return this.startEl(el).then(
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
    // Already holding real silence. (The idle element may instead still be sounding an earlier
    // track's tail, kept by a skip to the preloaded track: swap that for silence, or a second skip
    // before the new track starts would play the old song under it.)
    if (this.silent === other && !this.loadedVideo.has(other)) return;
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
    if (this.crossfadeSuppressed || this.sleepFade || this.fade || this.gaplessPending || !s.item || s.advanced || this.gaplessOff === s.token) return;
    if (!store.playing || el.paused || el !== this.el || this.resolvingToken !== null) return;
    const remaining = (s.end ?? effectiveDuration(s.item.track.duration, el.duration)) - el.currentTime;
    const step = gaplessStep(remaining, gaplessLead(isIOS()));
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
      this.syncMuted(); // only preloading: muted until its handoff starts it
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
    const pending = { to };
    this.gaplessPending = pending;
    eqBeforePlay();
    this.startEl(to).then(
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
        this.endHistory('finished');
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

  /**
   * Stall watchdog while playing is wanted. No progress for STALL_RELOAD_MS: reload the source at
   * the same spot once (a stream connection that hangs without an error event never recovers by
   * itself), then give the track up STALL_MS after that. A spot already retried waits out the rest
   * of STALL_MS. `final`: this check gives up (armed by a reload, or after a refused retry).
   */
  private armStall(final = false, ms = final ? STALL_MS : STALL_RELOAD_MS): void {
    this.clearStall();
    const token = this.session.token;
    const el = this.el;
    const at = el.currentTime;
    this.stallTimer = window.setTimeout(() => {
      this.stallTimer = undefined;
      if (token !== this.session.token || el !== this.el || this.resolvingToken !== null) return;
      if (!usePlayerStore.getState().playing) return;
      const s = this.session;
      const pos = this.mediaTime();
      const canRetry = s.retryAt === null || pos > s.retryAt + 5;
      switch (stallAction(el.currentTime !== at && el.readyState >= 3, final, canRetry)) {
        case 'reload':
          s.retryAt = pos;
          this.reloadAt(el, pos); // re-arms the final check
          return;
        case 'wait':
          this.armStall(true, STALL_MS - STALL_RELOAD_MS);
          return;
        case 'fail':
          this.fail();
          return;
        default:
      }
    }, ms);
  }

  private clearStall(): void {
    window.clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
  }

  private fail(): void {
    const item = this.session.item;
    // Already gave up on it: the error event and the rejected play() both report one failure.
    if (!item || this.session.failed) return;
    this.clearTimers();
    if (!usePlayerStore.getState().playing) {
      // Paused (a restored or interrupted track whose source died): never skip on its own; play reloads it.
      this.session.failed = true;
      usePlayerStore.getState().setStatus('paused');
      return;
    }
    // Offline and not downloaded (often learned only from this failure): same notice as a tap.
    if (isOffline() && !downloadedIdFor(item.track)) return this.skipNotDownloaded(item);
    this.endHistory('stopped');
    this.session.advanced = true;
    toast(`Couldn't play ${item.track.title} — skipped`);
    this.failures += 1;
    if (this.failures >= MAX_CONSECUTIVE_FAILURES) {
      this.failures = 0;
      this.session.failed = true;
      this.pauseEl(this.el);
      usePlayerStore.setState({ playing: false, status: 'paused' });
      return;
    }
    usePlayerStore.getState().next(false);
  }

  // ----- reporting -----

  /**
   * History, one row per listen: reported once it counts as a stream, again when it ends (and as
   * "stopped" whenever the page may die). The server merges reports by play id, keeping the most
   * listened seconds and the final end reason, and decides what counts as a stream.
   */
  private historyBody(endReason: EndReason | null): Record<string, unknown> | null {
    const s = this.session;
    if (!s.item || s.historyEnded || s.playedSec <= 0) return null;
    if (!s.playId) s.playId = newPlayId();
    const position = clamp(s.lastTime - s.start, 0, s.duration || Number.MAX_VALUE);
    const ctx = usePlayerStore.getState().context;
    return {
      track: s.item.track,
      position,
      contextRoute: ctx?.route ?? null,
      contextLabel: ctx?.label ?? null,
      playId: s.playId,
      // A new play that began past the stream threshold (Connect hand-over, a spot whose earlier
      // play is unknown here) also counts once it reaches the end.
      resumed: s.freshPlay && isContinuation(s.listen, s.start, s.duration),
      seconds: Math.round(s.playedSec * 10) / 10,
      duration: s.duration || null,
      endReason,
    };
  }

  private postHistory(): void {
    const s = this.session;
    if (s.historyPosted || s.playedSec < streamThreshold(s.duration)) return;
    const body = this.historyBody(null);
    if (!body) return;
    s.historyPosted = true;
    recordPlay(body);
  }

  /**
   * Before `item` replaces the session: the play to carry on, if it is the same queue item (a reload
   * after an error or interruption, a resolve finishing) or the item whose unfinished play was saved
   * at the last launch. Any other play ends here.
   */
  private takePlay(item: QueueItem): SavedPlay | null {
    const restored = this.restoredPlay;
    this.restoredPlay = null;
    const s = this.session;
    if (s.item?.uid === item.uid && !s.historyEnded && (s.playId || s.playedSec > 0)) {
      if (!s.playId) s.playId = newPlayId();
      return { uid: item.uid, playId: s.playId, seconds: s.playedSec, posted: s.historyPosted };
    }
    this.endHistory(s.item?.uid === item.uid ? 'stopped' : replacedReason(s.listen, Date.now()));
    return restored?.uid === item.uid ? restored : null;
  }

  /** Keep updating a carried play: same play id, its seconds so far, already reported as a stream or not. */
  private carryPlay(play: SavedPlay | null): void {
    if (!play) return;
    const s = this.session;
    s.playId = play.playId;
    s.listen.seconds = play.seconds;
    s.playedSec = play.seconds;
    s.historyPosted = play.posted;
    s.freshPlay = false;
  }

  /** The listen is over: finished (ran to its end), skipped (another track picked), stopped (anything else). */
  private endHistory(reason: EndReason): void {
    const body = this.historyBody(reason);
    if (!body) return;
    this.session.historyEnded = true;
    recordPlay(body);
  }

  /** The page may be killed next (hidden, pagehide): store how far this listen got. */
  private checkpointHistory(): void {
    const body = this.historyBody('stopped');
    if (body) recordPlay(body, true);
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

  /**
   * Resolve the next tracks' streams ahead of time, next entry first, two at a time. Runs on load
   * and whenever the queue or Next Up changes; entries already waiting for a slot are not queued twice.
   */
  private prepareUpcoming(current: Track): void {
    for (const item of usePlayerStore.getState().getUpcoming(PREPARE_UPCOMING)) {
      if (this.preparing.has(item.uid)) continue;
      if (!isResolveOnPlay(item.track) && item.track.videoId === current.videoId) continue;
      this.preparing.add(item.uid);
      this.prepareLimit.run(() => {
        const done = isResolveOnPlay(item.track)
          ? // Fold the match's audio into the queue now and warm its stream here: the queue change
            // this causes skips the entry, which is still marked as preparing.
            resolveTrack(item.track.videoId).then((match) => {
              if (!match) return;
              usePlayerStore.getState().replaceTrack(item.uid, withResolvedAudio(item.track, match));
              return prepareStream(match.videoId);
            })
          : prepareStream(item.track.videoId);
        return done.catch(() => undefined).finally(() => this.preparing.delete(item.uid));
      });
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
    this.clearResumeCheck();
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
 * The answer's loudness is kept for volume leveling. Settles (never rejects) when done or skipped.
 */
export function prepareStream(videoId: string): Promise<void> {
  if (isResolveOnPlayId(videoId)) {
    // Pre-resolve the track (the engine swaps it in when it plays), then warm the match's stream.
    return resolveTrack(videoId)
      .then((match) => (match ? prepareStream(match.videoId) : undefined))
      .catch(() => undefined);
  }
  const now = Date.now();
  const at = prepared.get(videoId);
  if (at !== undefined && now - at < PREPARE_TTL_MS) return Promise.resolve();
  prepared.set(videoId, now);
  return api
    .post<{ loudnessDb?: number | null }>(`/api/stream/${encodeURIComponent(videoId)}/prepare`)
    .then((r) => {
      const known = loudness.has(videoId);
      loudness.set(videoId, typeof r.loudnessDb === 'number' ? r.loudnessDb : null);
      if (!known) onLoudness?.(videoId);
    })
    .catch(() => void prepared.delete(videoId));
}

let instance: Engine | null = null;

/** The singleton engine; creates the <audio> element on first use. */
export function getEngine(): Engine {
  instance ??= new Engine();
  return instance;
}

export type { Engine };
