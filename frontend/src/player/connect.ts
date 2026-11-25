/**
 * Connect: cross-device playback (docs/API.md "Connect").
 *
 * One device is *active*: it plays audio and publishes its state. Every other device is
 * *passive*: it shows the remote track with extrapolated progress, sends remote commands, and
 * can take playback over. Remote state lives in its own store and is never copied into the
 * player store (the engine, persistence and Media Session all follow that one).
 */
import { useMemo } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { api, isApiError } from '../api/client';
import { isOffline, useConnectivity } from '../api/connectivity';
import type {
  ConnectCommand,
  ConnectDevice,
  ConnectDevices,
  ConnectPublish,
  ConnectQueueEdit,
  ConnectRemoteAction,
  ConnectSnapshot,
  ConnectState,
  Track,
} from '../api/types';
import { toast } from '../ui/toast';
import { adoptionFor, afterReconnect, queueKeyOf, sessionOrphaned, slotIsCurrent } from './connectQueue';
import { getEngine } from './engine';
import { isGestureActive, onGestureEnd } from './gesture';
import { useProgress } from './progress';
import type { ProgressState } from './progress';
import { newQueueUid, usePlayerStore } from './store';
import type { PlaybackContext, PlayerState, QueueItem } from './store';

const DEVICE_KEY = 'bootleg-connect-device';
const HEARTBEAT_MS = 5_000;
const REMOTE_TICK_MS = 250;
const MAX_QUEUE = 200;
const QUEUE_HISTORY = 20;
const MAX_BACKOFF_MS = 30_000;
/** An optimistic remote queue edit shows this long at most when the active device never republishes. */
const QUEUE_EDIT_MS = 5_000;
const COMMAND_TIMEOUT_MS = 8_000;

type RemoteState = ConnectState & { queue: Track[]; queueIds: string[] };

/** The remote queue as the passive Queue panel shows it: Next Up, then the rest. */
export interface RemoteQueueEdit {
  /** `remote.queueRev` the edit was made against; a newer queue from the server replaces it. */
  rev: number;
  nextUp: QueueItem[];
  rest: QueueItem[];
}

interface ConnectStore {
  deviceId: string;
  deviceName: string;
  /** Latest session state from the server; null until known, and while offline. */
  remote: RemoteState | null;
  devices: ConnectDevice[];
  /** serverTime - Date.now() from the latest event. */
  skew: number;
  /** The server lists this device as the active one. */
  active: boolean;
  /** A takeover could not start audio without a gesture: show "Tap to play here". */
  tapToPlay: boolean;
  /** Passive queue edits sent but not yet republished by the active device. */
  queueEdit: RemoteQueueEdit | null;
}

// ---- device identity -------------------------------------------------------------------

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes); // works outside secure contexts, unlike randomUUID
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function saveDeviceId(id: string): void {
  try {
    sessionStorage.setItem(DEVICE_KEY, id);
  } catch {
    /* storage unavailable */
  }
}

/** This tab made up its id at load (none saved): no other tab can hold it. */
let freshDeviceId = false;

/** Per tab: two tabs on one computer are two devices. */
function loadDeviceId(): string {
  try {
    const saved = sessionStorage.getItem(DEVICE_KEY);
    if (saved && /^[A-Za-z0-9_-]{8,64}$/.test(saved)) return saved;
  } catch {
    /* storage unavailable */
  }
  const id = randomId();
  saveDeviceId(id);
  freshDeviceId = true;
  return id;
}

type DeviceClaim = { type: 'claim' | 'taken'; id: string };

/**
 * A duplicated or window.open'd tab gets a copy of sessionStorage, so its saved id may belong to
 * a live tab. Announce the id; a live tab holding it answers, and this tab takes a new one.
 * A reload keeps its id: the old page is gone and cannot answer. The channel stays open so this
 * tab answers later tabs. Resolves once the id is settled. A live tab answers within a few ms
 * (BroadcastChannel stays in the browser), and the first stream waits on this, so keep it short.
 */
export function ensureUniqueDeviceId(channel: BroadcastChannel, waitMs = 50): Promise<void> {
  const asked = useConnect.getState().deviceId;
  return new Promise((resolve) => {
    let settled = false;
    const settle = () => {
      settled = true;
      resolve();
    };
    const timer = window.setTimeout(settle, waitMs);
    channel.onmessage = (e: MessageEvent<DeviceClaim>) => {
      const mine = useConnect.getState().deviceId;
      if (e.data?.type === 'claim' && e.data.id === mine) {
        channel.postMessage({ type: 'taken', id: mine } satisfies DeviceClaim);
      } else if (!settled && e.data?.type === 'taken' && e.data.id === asked) {
        // Once settled, the id is in use on the stream; a late 'taken' is another tab's answer.
        const id = randomId();
        saveDeviceId(id);
        useConnect.setState({ deviceId: id });
        window.clearTimeout(timer);
        settle();
      }
    };
    channel.postMessage({ type: 'claim', id: asked } satisfies DeviceClaim);
  });
}

function deviceName(): string {
  if (typeof navigator === 'undefined') return 'Browser';
  const ua = navigator.userAgent;
  if (/iPhone|iPod/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh|Mac OS X/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/Linux|X11|CrOS/.test(ua)) return 'Linux PC';
  return 'Browser';
}

export const useConnect = create<ConnectStore>(() => ({
  deviceId: typeof window === 'undefined' ? 'server-render' : loadDeviceId(),
  deviceName: deviceName(),
  remote: null,
  devices: [],
  skew: 0,
  active: false,
  tapToPlay: false,
  queueEdit: null,
}));

/** Extrapolated remote progress, refreshed a few times a second while passive. */
export const useRemoteProgress = create<{ position: number; duration: number }>(() => ({ position: 0, duration: 0 }));

// ---- derived views ---------------------------------------------------------------------

function computePassive(c: ConnectStore, localPlaying: boolean): boolean {
  const r = c.remote;
  return !localPlaying && !!r?.track && r.activeDeviceId !== null && r.activeDeviceId !== c.deviceId;
}

/** Another device plays and this one does not: show the remote session and drive it remotely. */
export function isPassive(): boolean {
  return computePassive(useConnect.getState(), usePlayerStore.getState().playing);
}

export function usePassive(): boolean {
  const localPlaying = usePlayerStore((s) => s.playing);
  return useConnect((c) => computePassive(c, localPlaying));
}

/** The track the player UI shows: the remote one while passive, else the local one. */
export function useDisplayTrack(): Track | undefined {
  const passive = usePassive();
  const remote = useConnect((c) => c.remote?.track ?? undefined);
  const local = usePlayerStore((s) => s.current?.track);
  return passive ? remote : local;
}

/** Shown play/pause state. */
export function useDisplayPlaying(): boolean {
  const passive = usePassive();
  const remote = useConnect((c) => !!c.remote?.playing);
  const local = usePlayerStore((s) => s.playing);
  return passive ? remote : local;
}

export function useDisplayContext(): PlaybackContext | null {
  const passive = usePassive();
  const remote = useConnect((c) => c.remote?.context ?? null);
  const local = usePlayerStore((s) => s.context);
  return passive ? (remote as PlaybackContext | null) : local;
}

/** Name of the device that plays, while passive; else null. */
export function usePassiveDeviceName(): string | null {
  const passive = usePassive();
  const name = useConnect((c) => c.devices.find((d) => d.id === c.remote?.activeDeviceId)?.name ?? 'another device');
  return passive ? name : null;
}

const trackDuration = (t: Track) => (t.segmentEnd != null ? Math.max(0, t.segmentEnd - (t.segmentStart ?? 0)) : t.duration);

/** Remote position now: `position + elapsed * rate` while playing, capped at the duration. */
function extrapolate(r: ConnectState, skew: number): number {
  const dur = r.track ? trackDuration(r.track) : 0;
  let pos = r.position;
  if (r.playing) pos += (Math.max(0, Date.now() + skew - r.updatedAt) / 1000) * r.rate;
  return Math.min(Math.max(0, pos), dur > 0 ? dur : Number.MAX_VALUE);
}

type DisplayProgress = Pick<ProgressState, 'position' | 'duration' | 'buffered'>;

/** Progress the UI shows; read in paint callbacks. */
export function getDisplayProgress(): DisplayProgress {
  if (!isPassive()) return useProgress.getState();
  const { remote, skew } = useConnect.getState();
  if (!remote?.track) return { position: 0, duration: 0, buffered: 0 };
  return { position: extrapolate(remote, skew), duration: trackDuration(remote.track), buffered: 0 };
}

/**
 * Call `fn` whenever the displayed progress may have changed. Held while the Now Playing sheet is
 * being dragged (its frames come first); one catch-up call when the gesture ends.
 */
export function subscribeDisplayProgress(fn: () => void): () => void {
  let missed = false;
  const run = () => {
    if (isGestureActive()) missed = true;
    else fn();
  };
  const unsubs = [
    useProgress.subscribe(run),
    useRemoteProgress.subscribe(run),
    useConnect.subscribe(run),
    usePlayerStore.subscribe((s, p) => s.playing !== p.playing && run()),
    onGestureEnd(() => {
      if (!missed) return;
      missed = false;
      fn();
    }),
  ];
  return () => unsubs.forEach((u) => u());
}

export function useDisplayProgress<T>(select: (p: { position: number; duration: number }) => T): T {
  const passive = usePassive();
  const local = useProgress(select);
  const remote = useRemoteProgress(select);
  return passive ? remote : local;
}

// ---- state from the server -------------------------------------------------------------

/** Version floor; reset on every (re)open because the server restarts its counter at 0. */
let appliedVersion = -1;
/** The stream (re)opened: the next state settles audio this device played while the server could not see it. */
let resyncPending = false;
/** Yielded on reconnect to this device before its name was known: toast once the device list arrives. */
let yieldToastFor: string | null = null;

function applyState(s: ConnectState): void {
  if (s.version < appliedVersion) return;
  appliedVersion = s.version;
  const c = useConnect.getState();
  const resync = resyncPending;
  resyncPending = false;
  const kept = c.remote && c.remote.queueRev === s.queueRev ? c.remote : null;
  // Every heartbeat echoes the session as fresh objects: keep the old ones while their content is
  // the same, so components selecting the track, context or queue do not re-render every 5 s.
  const track = unchanged(c.remote?.track, s.track);
  const context = unchanged(c.remote?.context, s.context);
  const queue = unchanged(kept?.queue, s.queue ?? kept?.queue ?? (track ? [track] : []));
  const queueIds = unchanged(kept?.queueIds, s.queue ? (s.queueIds ?? []) : (kept?.queueIds ?? []));
  const active = s.activeDeviceId === c.deviceId;
  const queueEdit = c.queueEdit && c.queueEdit.rev === s.queueRev ? c.queueEdit : null;
  useConnect.setState({
    remote: { ...s, track, context, queue, queueIds },
    skew: s.serverTime - Date.now(),
    active,
    queueEdit,
  });
  if (c.active && !active && s.activeDeviceId !== null && !transferring) loseActivity();
  // The device that held the session timed out (paused and asleep): hold its track here, paused, so
  // Play continues the session on this device rather than resuming this device's own older track.
  if (!transferring && !usePlayerStore.getState().playing && sessionOrphaned(c.remote?.activeDeviceId, s, c.deviceId)) {
    adoptRemote({ ...s, queue, queueIds }, s.position, false);
  }
  if (resync && !transferring) {
    const action = afterReconnect(usePlayerStore.getState().playing, c.deviceId, s);
    if (action === 'yield' && s.activeDeviceId) {
      // Another device played on while this one was offline: stop here rather than fight it.
      loseActivity();
      yieldToastFor = s.activeDeviceId;
      toastYield(c.devices);
    } else if (action === 'claim' && !active) schedulePublish(true);
  }
  // Silent too long and timed out, but still playing here: publishing makes this device active again.
  // (`claim` lets a non-active device PUT; the server ignores it while no device is active.)
  if (!active && s.activeDeviceId === null && usePlayerStore.getState().playing) schedulePublish(true);
  tickRemote();
}

/** `prev` when it holds the same data as `next` (both plain JSON from the server), else `next`. */
function unchanged<T>(prev: T | undefined, next: T): T {
  return prev !== undefined && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

function applyDevices(d: ConnectDevices): void {
  useConnect.setState({ devices: d.devices, skew: d.serverTime - Date.now() });
  toastYield(d.devices);
}

function toastYield(devices: ConnectDevice[]): void {
  const name = devices.find((d) => d.id === yieldToastFor)?.name;
  if (!name) return;
  yieldToastFor = null;
  toast(`Playing on ${name}`);
}

/** Another device took over: stop local audio and turn passive. */
function loseActivity(): void {
  useConnect.setState({ active: false, tapToPlay: false });
  sentQueueRev = -1;
  if (usePlayerStore.getState().playing) usePlayerStore.getState().pause();
}

function tickRemote(): void {
  if (!isPassive()) return;
  const p = getDisplayProgress();
  const cur = useRemoteProgress.getState();
  if (Math.abs(cur.position - p.position) >= 0.05 || cur.duration !== p.duration) {
    useRemoteProgress.setState({ position: p.position, duration: p.duration });
  }
}

// ---- publishing (active device) --------------------------------------------------------

let lastSeq = 0;
let lastQueueKey = '';
/** Server queueRev right after our last accepted queue; a different rev means it no longer has ours. */
let sentQueueRev = -1;
let pendingClaim: boolean | null = null;
/** A "Listen on this device" transfer is in flight: hold PUTs (they would 409 and pause us). */
let transferring = false;

function nextSeq(): number {
  lastSeq = Math.max(Date.now(), lastSeq + 1);
  return lastSeq;
}

/** Upcoming play order flattened (Next Up folded in), windowed around the current track. */
function flattenQueue(s: PlayerState): { items: QueueItem[]; index: number } {
  if (!s.current) return { items: [], index: 0 };
  const past = s.queue.slice(0, s.fromNextUp ? s.index + 1 : s.index);
  const all = [...past, s.current, ...s.nextUp, ...s.queue.slice(s.index + 1)];
  const at = past.length;
  const start = Math.max(0, Math.min(at - QUEUE_HISTORY, all.length - MAX_QUEUE));
  return { items: all.slice(start, start + MAX_QUEUE), index: at - start };
}

/** Coalesce the changes of one tick into one PUT. `claim` = playback started on this device. */
function schedulePublish(claim: boolean): void {
  if (pendingClaim !== null) {
    pendingClaim ||= claim;
    return;
  }
  pendingClaim = claim;
  queueMicrotask(() => {
    const c = pendingClaim ?? false;
    pendingClaim = null;
    void publish(c);
  });
}

/** `at`: server-clock ms when `position` was read (older servers ignore it). */
type PublishBody = ConnectPublish & { at?: number };

function buildBody(s: PlayerState, playing: boolean): { body: PublishBody; queueKey: string } {
  const { items, index } = flattenQueue(s);
  const upcomingTotal = s.current ? s.nextUp.length + Math.max(0, s.queue.length - 1 - s.index) : 0;
  const queueKey = queueKeyOf(items);
  // Full body every time: the server overwrites every field except `queue` on each PUT.
  const body: PublishBody = {
    deviceId: useConnect.getState().deviceId,
    seq: nextSeq(),
    track: s.current?.track ?? null,
    index,
    nextUpCount: Math.min(s.nextUp.length, Math.max(0, items.length - index - 1)),
    upcomingTotal,
    context: s.context ? { kind: s.context.kind, label: s.context.label, route: s.context.route ?? null } : null,
    // Read from the element now: the progress store lags up to 250 ms.
    position: Math.max(0, getEngine().livePosition()),
    playing,
    // `playing` is the user's intent; while the audio loads or buffers the position holds still,
    // so passive devices must not count on.
    rate: playing && (s.status === 'loading' || s.status === 'buffering') ? 0 : 1,
    // When `position` was read, in server time, so the hub can discount the upload delay.
    at: Math.round(Date.now() + useConnect.getState().skew),
    shuffle: s.shuffle,
    repeat: s.repeat,
  };
  if (queueKey !== lastQueueKey || useConnect.getState().remote?.queueRev !== sentQueueRev) {
    body.queue = items.map((i) => i.track);
    body.queueIds = items.map((i) => i.uid);
  }
  return { body, queueKey };
}

async function publish(claim: boolean): Promise<void> {
  if (!started || stopped || transferring || isOffline()) return;
  const c = useConnect.getState();
  const s = usePlayerStore.getState();
  // Only the active device publishes, or one that just started playing (that claims).
  // An idle tab must never PUT: with no device active, the first PUT wins.
  if (!c.active && !(claim && s.playing)) return;
  const { body, queueKey } = buildBody(s, s.playing);
  if (!c.active) body.claim = true;
  try {
    const r = await api.put<{ accepted: boolean; state: ConnectState }>('/api/connect/state', body);
    if (r.accepted && body.queue) {
      lastQueueKey = queueKey;
      sentQueueRev = r.state.queueRev;
    }
    applyState(r.state);
  } catch (e) {
    if (isApiError(e) && e.status === 409 && e.error === 'not_active') loseActivity();
  }
}

// ---- commands (sent and received) ------------------------------------------------------

function onCommand(cmd: ConnectCommand): void {
  const store = usePlayerStore.getState();
  useConnect.setState({ skew: cmd.serverTime - Date.now() });
  switch (cmd.action) {
    case 'play':
      store.resume();
      return;
    case 'pause':
      store.pause();
      return;
    case 'next':
      store.next(false);
      return;
    case 'prev':
      store.prev();
      return;
    case 'seek':
      if (typeof cmd.position === 'number') store.seek(cmd.position);
      return;
    case 'transferAway':
      loseActivity();
      return;
    case 'takeOver':
      takeOver(cmd.state, cmd.fromDeviceId);
      return;
    default:
      applyQueueEdit(cmd);
  }
}

/** A passive device edited our queue: apply it here; the store change republishes it. */
function applyQueueEdit(cmd: ConnectQueueEdit): void {
  const store = usePlayerStore.getState();
  switch (cmd.action) {
    case 'queueAdd':
      if (cmd.at === 'next') store.playNext(cmd.tracks, cmd.itemIds);
      else store.addToQueue(cmd.tracks, cmd.itemIds);
      return;
    case 'queueRemove':
      store.removeFromQueue(cmd.itemId);
      return;
    case 'queueMove':
      moveLocal(cmd.itemId, cmd.toIndex);
      return;
    case 'playQueueItem':
      store.playItem(cmd.itemId);
      return;
    case 'clearNextUp':
      store.clearNextUp();
      return;
  }
}

/** Move `list`'s entry `uid` to `toIndex` (clamped); null when it is not there. */
function moved(list: QueueItem[], uid: string, toIndex: number): QueueItem[] | null {
  const item = list.find((i) => i.uid === uid);
  if (!item) return null;
  const rest = list.filter((i) => i !== item);
  rest.splice(Math.min(Math.max(0, toIndex), rest.length), 0, item);
  return rest;
}

/** Move an upcoming entry within its own section (Next Up, or the rest of the queue). */
function moveLocal(uid: string, toIndex: number): void {
  const s = usePlayerStore.getState();
  const nextUp = moved(s.nextUp, uid, toIndex);
  if (nextUp) return s.reorderNextUp(nextUp);
  const rest = moved(s.queue.slice(s.index + 1), uid, toIndex);
  if (rest) s.reorderQueue(rest);
}

/** Load the remote session here at `position`. Synchronous up to `play()`, so a tap counts as the gesture. */
function adoptRemote(r: ConnectState & { queue: Track[] }, position: number, playing: boolean): void {
  if (!r.track) return;
  const { tracks, index } = adoptionFor({ track: r.track, queue: r.queue, queueIds: r.queueIds ?? [], index: r.index });
  const store = usePlayerStore.getState();
  store.adopt(tracks, index, (r.context as PlaybackContext | null) ?? null, playing, {
    shuffle: r.shuffle,
    repeat: r.repeat,
  });
  if (position > 0) usePlayerStore.getState().seek(position);
}

function takeOver(state: ConnectState & { queue: Track[] }, from: string): void {
  applyState(state);
  useConnect.setState({ active: true });
  const me = useConnect.getState().deviceId;
  const s = usePlayerStore.getState();
  // Our own "Listen on this device" already started playback in the tap handler.
  if (from === me || transferring || (s.playing && s.current?.track.id === state.track?.id)) return;
  if (!state.track) return;
  adoptRemote(state, extrapolate(state, useConnect.getState().skew), state.playing);
}

/**
 * Commands go out one at a time, in order: "Add to Queue" then "Next" must reach the active
 * device in that order, or it skips to the wrong track. Resolves false when the send failed.
 */
let sendChain: Promise<unknown> = Promise.resolve();
function sendCommand(cmd: { action: ConnectRemoteAction; position?: number } | ConnectQueueEdit): Promise<boolean> {
  const deviceId = useConnect.getState().deviceId;
  const sent = sendChain.then(() =>
    // Time-boxed: one hung request on a weak connection must not hold every later command.
    api.post('/api/connect/command', { deviceId, ...cmd }, { signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS) }).then(
      () => true,
      (e: unknown) => {
        if (isApiError(e) && e.error === 'no_active_device') fallBackLocal(cmd.action === 'play');
        else toast("Couldn't reach the other device");
        return false;
      },
    ),
  );
  sendChain = sent;
  return sent;
}

/**
 * The device we were driving stopped (closed or went offline) before the server noticed. Stop
 * showing it as playing and carry on here from what it last published: playing when the user
 * pressed Play (iOS may still hold that until the next tap), else paused with an offer to play.
 */
function fallBackLocal(play: boolean): void {
  const c = useConnect.getState();
  const r = c.remote;
  if (!r?.track || !isPassive()) {
    toast('That device is no longer playing');
    return;
  }
  const position = extrapolate(r, c.skew);
  useConnect.setState({ remote: { ...r, activeDeviceId: null, playing: false }, queueEdit: null });
  adoptRemote(r, position, play);
  if (play) toast('That device stopped — playing here');
  else toast('That device stopped playing', { action: { label: 'Play here', onClick: () => usePlayerStore.getState().resume() } });
}

function remoteCommand(action: ConnectRemoteAction, position?: number): void {
  const c = useConnect.getState();
  const r = c.remote;
  if (r && (action === 'play' || action === 'pause' || action === 'seek')) {
    // Optimistic: the next `state` (higher version) replaces this.
    useConnect.setState({
      remote: {
        ...r,
        position: action === 'seek' && position !== undefined ? position : extrapolate(r, c.skew),
        playing: action === 'seek' ? r.playing : action === 'play',
        updatedAt: Date.now() + c.skew,
      },
    });
    tickRemote();
  }
  void sendCommand({ action, position });
}

/** Player controls: drive the remote device while passive, else the local player. */
export const transport = {
  /**
   * Pause still drives the device that plays. Play while another device holds a paused session
   * moves playback here (the device you pressed Play on), not back to the last device.
   */
  toggle(): void {
    if (!isPassive()) usePlayerStore.getState().toggle();
    else if (useConnect.getState().remote?.playing) remoteCommand('pause');
    else if (isOffline()) remoteCommand('play');
    else listenHere();
  },
  next(): void {
    if (isPassive()) remoteCommand('next');
    else usePlayerStore.getState().next(false);
  },
  prev(): void {
    if (isPassive()) remoteCommand('prev');
    else usePlayerStore.getState().prev();
  },
  /** Swipes: always the previous track, never a restart. A remote device applies its own prev rule. */
  prevTrack(): void {
    if (isPassive()) remoteCommand('prev');
    else usePlayerStore.getState().prev(true);
  },
  seek(seconds: number): void {
    if (isPassive()) remoteCommand('seek', Math.max(0, seconds));
    else usePlayerStore.getState().seek(seconds);
  },
};

// ---- queue: the local one, or the active device's while passive -------------------------

export interface RemoteQueueView {
  current: QueueItem | null;
  nextUp: QueueItem[];
  rest: QueueItem[];
  /** Upcoming tracks on the active device beyond the published window. */
  more: number;
  /** Entries carry the active device's ids, so they can be removed, moved and played. */
  editable: boolean;
}

type RemoteQueueSource = Pick<
  RemoteState,
  'track' | 'queue' | 'queueIds' | 'index' | 'queueRev' | 'nextUpCount' | 'upcomingTotal'
>;

/** The active device's queue from its published window, with a pending optimistic edit applied. */
function remoteQueueView(r: RemoteQueueSource | null, edit: RemoteQueueEdit | null): RemoteQueueView {
  if (!r?.track) return { current: null, nextUp: [], rest: [], more: 0, editable: false };
  const playingTrack = r.track;
  const aligned = slotIsCurrent({ ...r, track: playingTrack });
  const editable = aligned && r.queueIds.length === r.queue.length;
  const items = r.queue.map((track, i) => ({ uid: editable ? (r.queueIds[i] as string) : `remote-${i}`, track: i === r.index ? playingTrack : track }));
  const current = aligned ? (items[r.index] as QueueItem) : { uid: 'remote-current', track: r.track };
  const upcoming = aligned ? items.slice(r.index + 1) : [];
  const more = r.upcomingTotal != null ? Math.max(0, r.upcomingTotal - upcoming.length) : 0;
  if (edit && edit.rev === r.queueRev) return { current, nextUp: edit.nextUp, rest: edit.rest, more, editable };
  const split = Math.min(Math.max(0, r.nextUpCount ?? 0), upcoming.length);
  return { current, nextUp: upcoming.slice(0, split), rest: upcoming.slice(split), more, editable };
}

export function useRemoteQueue(): RemoteQueueView {
  // Only the queue fields: position and version change on every heartbeat.
  const remote = useConnect(
    useShallow((c): RemoteQueueSource | null =>
      c.remote
        ? {
            track: c.remote.track,
            queue: c.remote.queue,
            queueIds: c.remote.queueIds,
            index: c.remote.index,
            queueRev: c.remote.queueRev,
            nextUpCount: c.remote.nextUpCount,
            upcomingTotal: c.remote.upcomingTotal,
          }
        : null,
    ),
  );
  const edit = useConnect((c) => c.queueEdit);
  return useMemo(() => remoteQueueView(remote, edit), [remote, edit]);
}

let queueEditTimer: number | undefined;

/**
 * Show a remote queue edit at once. The active device's republished queue (a newer queueRev)
 * replaces it; a failed send, or no republish within QUEUE_EDIT_MS, drops it.
 */
function editRemote(change: (v: RemoteQueueView) => Pick<RemoteQueueView, 'nextUp' | 'rest'> | null, cmd: ConnectQueueEdit): void {
  const c = useConnect.getState();
  const view = remoteQueueView(c.remote, c.queueEdit);
  const next = c.remote && view.editable ? change(view) : null;
  let edit: RemoteQueueEdit | null = null;
  if (c.remote && next) {
    edit = { rev: c.remote.queueRev, ...next };
    useConnect.setState({ queueEdit: edit });
    window.clearTimeout(queueEditTimer);
    queueEditTimer = window.setTimeout(() => {
      if (useConnect.getState().queueEdit === edit) useConnect.setState({ queueEdit: null });
    }, QUEUE_EDIT_MS);
  }
  void sendCommand(cmd).then((ok) => {
    if (!ok && edit && useConnect.getState().queueEdit === edit) useConnect.setState({ queueEdit: null });
  });
}

function addTracks(tracks: Track[], at: 'next' | 'end'): string[] | null {
  if (tracks.length === 0) return null;
  const uids = tracks.map(() => newQueueUid());
  if (isPassive()) {
    const items = tracks.map((track, i) => ({ uid: uids[i] as string, track }));
    editRemote(
      (v) => ({ nextUp: at === 'next' ? [...items, ...v.nextUp] : [...v.nextUp, ...items], rest: v.rest }),
      { action: 'queueAdd', tracks, itemIds: uids, at },
    );
    return uids;
  }
  const store = usePlayerStore.getState();
  const startsPlayback = store.current === null;
  if (at === 'next') store.playNext(tracks, uids);
  else store.addToQueue(tracks, uids);
  return startsPlayback ? null : uids;
}

/**
 * Queue edits from the UI. While passive they edit the active device's queue (remote command,
 * shown optimistically); otherwise the local player's. Entries are named by `QueueItem.uid`.
 */
export const queueActions = {
  /** Add to Queue (after Next Up). Returns the new entries' uids, or null when it started playback instead. */
  add: (tracks: Track[]): string[] | null => addTracks(tracks, 'end'),
  /** Play Next. Same return as `add`. */
  playNext: (tracks: Track[]): string[] | null => addTracks(tracks, 'next'),
  remove(uid: string): void {
    if (!isPassive()) return usePlayerStore.getState().removeFromQueue(uid);
    editRemote(
      (v) => ({ nextUp: v.nextUp.filter((i) => i.uid !== uid), rest: v.rest.filter((i) => i.uid !== uid) }),
      { action: 'queueRemove', itemId: uid },
    );
  },
  /** Move an upcoming entry to `toIndex` within its own section (Next Up, or the rest). */
  move(uid: string, toIndex: number): void {
    if (!isPassive()) return moveLocal(uid, toIndex);
    editRemote(
      (v) => {
        const nextUp = moved(v.nextUp, uid, toIndex);
        if (nextUp) return { nextUp, rest: v.rest };
        const rest = moved(v.rest, uid, toIndex);
        return rest ? { nextUp: v.nextUp, rest } : null;
      },
      { action: 'queueMove', itemId: uid, toIndex },
    );
  },
  /** Play an entry already in the queue. */
  jump(uid: string): void {
    if (!isPassive()) return usePlayerStore.getState().playItem(uid);
    void sendCommand({ action: 'playQueueItem', itemId: uid });
  },
  clearNextUp(): void {
    if (!isPassive()) return usePlayerStore.getState().clearNextUp();
    editRemote((v) => ({ nextUp: [], rest: v.rest }), { action: 'clearNextUp' });
  },
};

/**
 * "Listen on this device". Call from the tap handler: on iOS audio only starts inside a gesture,
 * so playback starts from the locally known state first, then the server is told.
 */
export function listenHere(): void {
  const c = useConnect.getState();
  const r = c.remote;
  if (!r?.track || isOffline()) return;
  transferring = true;
  adoptRemote(r, extrapolate(r, c.skew), true);
  api
    .post<ConnectSnapshot>('/api/connect/transfer', { deviceId: c.deviceId, toDeviceId: c.deviceId })
    .then((st) => applyState(st))
    .catch(() => undefined) // playback already runs here; the claim below takes over anyway
    .finally(() => {
      transferring = false;
      useConnect.setState({ tapToPlay: false });
      schedulePublish(true);
    });
}

/** Device picker: move playback to `toDeviceId`. */
export function transferTo(toDeviceId: string): void {
  const c = useConnect.getState();
  if (toDeviceId === c.deviceId) return listenHere();
  api
    .post<ConnectSnapshot>('/api/connect/transfer', { deviceId: c.deviceId, toDeviceId })
    .then((st) => applyState(st)) // when this device was playing, applyState pauses it
    .catch((e: unknown) => {
      toast(isApiError(e) && e.error === 'device_offline' ? 'That device is offline' : "Couldn't switch devices");
    });
}

// ---- event stream ----------------------------------------------------------------------

let started = false;
/** Signed out: no stream, no publishing until the next startConnect(). */
let stopped = false;
let es: EventSource | null = null;
let backoff = 1_000;
let retryTimer: number | undefined;
/** The server ended our stream with `bye`: reopen only on the next visibility or focus. */
let byeWait = false;
/** The device id is checked against other tabs (ensureUniqueDeviceId); no stream before that. */
let idSettled = false;

function parse<T>(e: Event): T | null {
  try {
    return JSON.parse((e as MessageEvent<string>).data) as T;
  } catch {
    return null;
  }
}

function closeStream(): void {
  window.clearTimeout(retryTimer);
  retryTimer = undefined;
  es?.close();
  es = null;
}

function openStream(): void {
  closeStream();
  if (!idSettled || stopped || byeWait || isOffline()) return;
  appliedVersion = -1;
  resyncPending = true;
  const { deviceId, deviceName: name } = useConnect.getState();
  const src = new EventSource(`/api/connect/events?deviceId=${encodeURIComponent(deviceId)}&name=${encodeURIComponent(name)}`);
  es = src;
  src.onopen = () => {
    // Also runs after the browser reconnects by itself (server restart): versions restart at 0
    // and the new process has no queue.
    backoff = 1_000;
    appliedVersion = -1;
    sentQueueRev = -1;
  };
  src.addEventListener('state', (e) => {
    const s = parse<ConnectState>(e);
    if (s) applyState(s);
  });
  src.addEventListener('devices', (e) => {
    const d = parse<ConnectDevices>(e);
    if (d) applyDevices(d);
  });
  src.addEventListener('command', (e) => {
    const cmd = parse<ConnectCommand>(e);
    if (cmd) onCommand(cmd);
  });
  src.addEventListener('bye', () => {
    closeStream();
    byeWait = true;
  });
  src.onerror = () => {
    // CONNECTING: the browser retries by itself. CLOSED (HTTP error): retry with backoff.
    if (src.readyState !== EventSource.CLOSED || es !== src) return;
    es = null;
    if (isOffline()) return;
    retryTimer = window.setTimeout(openStream, backoff);
    backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
  };
  void refreshSnapshot();
}

/** GET the state at once (iOS may have missed events while suspended). */
async function refreshSnapshot(): Promise<void> {
  try {
    const snap = await api.get<ConnectSnapshot>('/api/connect/state');
    applyState(snap);
    useConnect.setState({ devices: snap.devices });
  } catch {
    /* offline or signed out: stay quiet */
  }
}

/** On pagehide while playing: tell the others that audio stopped. `keepalive` outlives the page. */
function publishFinalPause(): void {
  const c = useConnect.getState();
  const s = usePlayerStore.getState();
  if (!c.active || !s.playing || isOffline()) return;
  const { body } = buildBody(s, false);
  delete body.queue;
  delete body.queueIds;
  try {
    void fetch('/api/connect/state', {
      method: 'PUT',
      keepalive: true,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => undefined);
  } catch {
    /* ignore */
  }
}

/** Sign-out: close the stream and forget the session. Call before resetting the player. */
export function stopConnect(): void {
  stopped = true;
  closeStream();
  sentQueueRev = -1;
  lastQueueKey = '';
  useConnect.setState({ remote: null, devices: [], active: false, tapToPlay: false, queueEdit: null });
}

/** Start Connect. Safe to call repeatedly; call after the engine has started. */
export function startConnect(): void {
  if (started) {
    if (stopped) {
      stopped = false;
      openStream();
    }
    return;
  }
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  started = true;

  getEngine().onAutoplayBlocked = () => {
    if (useConnect.getState().active) useConnect.setState({ tapToPlay: true });
  };

  // Subscribed after the engine, so a seek or load has already updated the progress store.
  usePlayerStore.subscribe((s, p) => {
    const playStart = s.playing && (!p.playing || s.loadToken !== p.loadToken);
    if (s.playing && !p.playing && useConnect.getState().tapToPlay) useConnect.setState({ tapToPlay: false });
    // Every real status change: loading/buffering stops passive devices counting, playing/paused resumes.
    const settled = s.status !== p.status && s.status !== 'idle';
    if (
      playStart ||
      settled ||
      s.playing !== p.playing ||
      s.current !== p.current ||
      s.queue !== p.queue ||
      s.nextUp !== p.nextUp ||
      s.index !== p.index ||
      s.shuffle !== p.shuffle ||
      s.repeat !== p.repeat ||
      s.seekRequest !== p.seekRequest
    ) {
      schedulePublish(playStart);
    }
  });

  window.setInterval(() => {
    if (useConnect.getState().active) schedulePublish(false);
  }, HEARTBEAT_MS);
  window.setInterval(tickRemote, REMOTE_TICK_MS);

  useConnectivity.subscribe((s, p) => {
    const offline = !s.deviceOnline || !s.serverReachable;
    const was = !p.deviceOnline || !p.serverReachable;
    if (offline === was) return;
    if (offline) {
      // Quietly do nothing while offline; the local player keeps working.
      closeStream();
      useConnect.setState({ remote: null, devices: [], queueEdit: null });
    } else {
      openStream();
    }
  });

  const reopen = () => {
    byeWait = false;
    openStream();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') reopen();
  });
  window.addEventListener('focus', () => {
    if (byeWait) reopen();
  });
  window.addEventListener('pagehide', () => {
    publishFinalPause();
    closeStream();
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) reopen();
  });

  // Settle the id first, so a duplicated tab never connects under the original tab's id.
  const settled = () => {
    idSettled = true;
    openStream();
  };
  if (typeof BroadcastChannel === 'undefined') settled();
  // A freshly made id needs no answer to wait for; the channel still opens, to answer later tabs.
  else void ensureUniqueDeviceId(new BroadcastChannel('bootleg-connect-device'), freshDeviceId ? 0 : undefined).then(settled);
}
