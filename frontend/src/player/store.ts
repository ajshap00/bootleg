import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { PersistStorage, StorageValue } from 'zustand/middleware';
import { api } from '../api/client';
import type { Track } from '../api/types';
import { useProgress } from './progress';
import { shallowSame, windowQueue } from './persistWindow';

export interface QueueItem {
  /** Unique per queue entry, so the same track can appear twice. */
  uid: string;
  track: Track;
  /** Playlist entry this item was queued from, when played from a playlist row (duplicates differ). */
  entryId?: number;
}

export interface PlaybackContext {
  kind: 'album' | 'playlist' | 'search' | 'artist' | 'mixtape' | 'unofficial' | 'liked' | 'history' | 'other';
  /** Shown as "From <label>". */
  label: string;
  route?: string;
}

export type RepeatMode = 'off' | 'all' | 'one';
export type PlayerStatus = 'idle' | 'loading' | 'buffering' | 'playing' | 'paused';

export interface SeekRequest {
  /** Segment-relative seconds. */
  position: number;
  id: number;
}

interface PlayerData {
  /** Source list in play order (shuffled order when shuffle is on). */
  queue: QueueItem[];
  /** Index in `queue` of the current track, or of the last one played when `fromNextUp`. */
  index: number;
  /** User "Next Up" list; plays before the rest of `queue`. */
  nextUp: QueueItem[];
  current: QueueItem | null;
  fromNextUp: boolean;
  /** Original order, kept only while shuffle is on. */
  unshuffled: QueueItem[] | null;
  context: PlaybackContext | null;
  /** Desired state; the engine makes it real. */
  playing: boolean;
  /** Real state, written by the engine. */
  status: PlayerStatus;
  /** Bumped whenever the engine must (re)load `current`. */
  loadToken: number;
  seekRequest: SeekRequest | null;
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  autoplay: boolean;
  crossfadeSeconds: number;
  /** Volume leveling: play every track at one target loudness (about -9 LUFS; see leveling.ts). */
  leveling: boolean;
}

interface PlayerActions {
  /** `entryIds`: the playlist entry of each track, parallel to `tracks` (playing from a playlist). */
  play: (tracks: Track[], startIndex?: number, context?: PlaybackContext | null, entryIds?: number[]) => void;
  /**
   * Take over a session from another device (Connect): `tracks` is already in play order, so
   * nothing is reshuffled, and `playing` is kept as given. Seek afterwards for the position.
   */
  adopt: (tracks: Track[], index: number, context: PlaybackContext | null, playing: boolean, modes?: { shuffle: boolean; repeat: RepeatMode }) => void;
  /** Jump to an entry already in the queue. */
  playItem: (uid: string) => void;
  toggle: () => void;
  pause: () => void;
  resume: () => void;
  /** `auto` is true when the previous track ended by itself (repeat-one applies). */
  next: (auto?: boolean) => void;
  /** `force`: always step back (swipes), never restart the current track. */
  prev: (force?: boolean) => void;
  seek: (seconds: number) => void;
  /** `uids` names the new entries (a Connect remote add mints them); fresh ones otherwise. */
  playNext: (tracks: Track[], uids?: string[]) => void;
  addToQueue: (tracks: Track[], uids?: string[]) => void;
  removeFromQueue: (uid: string) => void;
  reorderNextUp: (items: QueueItem[]) => void;
  /** Reorder the upcoming part of the source queue (everything after the current index). */
  reorderQueue: (upcoming: QueueItem[]) => void;
  clearNextUp: () => void;
  /** Swap the track of one queue entry everywhere it appears (imported Spotify track → playable match). */
  replaceTrack: (uid: string, track: Track) => void;
  /** Drops the queue and current track (keeps settings). Used on sign-out. */
  resetSession: () => void;
  setShuffle: (on: boolean) => void;
  cycleRepeat: () => void;
  setVolume: (v: number) => void;
  setAutoplay: (on: boolean) => void;
  setCrossfade: (seconds: number) => void;
  setLeveling: (on: boolean) => void;
  setStatus: (status: PlayerStatus) => void;
  /** Tracks that will play after the current one, in order (Next Up first). */
  getUpcoming: (limit?: number) => QueueItem[];
  /** Entry that `next(true)` would play, or null. */
  peekNext: () => QueueItem | null;
  /** Fetch related tracks and append them when nothing is left to play. */
  fillAutoplay: (playAfter?: boolean) => void;
}

export type PlayerState = PlayerData & PlayerActions;

let uidCounter = 0;
// Session prefix keeps uids unique against queue entries restored from a previous launch.
const uidPrefix = Math.random().toString(36).slice(2, 7);
export const newQueueUid = (): string => `q${uidPrefix}${++uidCounter}`;
const makeItems = (tracks: Track[], uids?: string[]): QueueItem[] =>
  tracks.map((track, i) => ({ uid: uids?.[i] ?? newQueueUid(), track }));
let seekCounter = 0;
/** The related-tracks fetch in flight: the queue it fills, and whether to play once it lands. */
let autoplayFill: { queue: QueueItem[]; current: QueueItem; playAfter: boolean } | null = null;

function shuffled<T>(list: readonly T[]): T[] {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

/** Resolve what plays after the current entry. Pure, so `peekNext` and `next` agree. */
export function resolveNext(s: PlayerData, auto: boolean): Pick<PlayerData, 'current' | 'index' | 'fromNextUp' | 'nextUp'> | null {
  if (!s.current) return null;
  if (auto && s.repeat === 'one') return { current: s.current, index: s.index, fromNextUp: s.fromNextUp, nextUp: s.nextUp };
  const [head, ...rest] = s.nextUp;
  if (head) return { current: head, index: s.index, fromNextUp: true, nextUp: rest };
  const queued = s.queue[s.index + 1];
  if (queued) return { current: queued, index: s.index + 1, fromNextUp: false, nextUp: s.nextUp };
  if (s.repeat === 'all' && s.queue[0]) return { current: s.queue[0], index: 0, fromNextUp: false, nextUp: s.nextUp };
  return null;
}

/** `prev` past this many seconds into a track restarts it instead of stepping back. */
export const PREV_RESTART_S = 3;

/**
 * Entry that `prev()` steps back to, or null when it would restart the current track instead
 * (past PREV_RESTART_S in, or nothing before it). Pure, so the swipe carousels and `prev` agree.
 */
export function resolvePrev(s: PlayerData, position: number): Pick<PlayerData, 'current' | 'index'> | null {
  if (!s.current || position > PREV_RESTART_S) return null;
  const target = s.fromNextUp ? s.index : s.index - 1;
  const item = s.queue[target];
  if (item) return { current: item, index: target };
  const last = s.queue[s.queue.length - 1];
  if (s.repeat === 'all' && last && s.queue.length > 1) return { current: last, index: s.queue.length - 1 };
  return null;
}

function upcomingCount(s: PlayerData): number {
  return s.nextUp.length + Math.max(0, s.queue.length - 1 - s.index);
}

const initial: PlayerData = {
  queue: [],
  index: 0,
  nextUp: [],
  current: null,
  fromNextUp: false,
  unshuffled: null,
  context: null,
  playing: false,
  status: 'idle',
  loadToken: 0,
  seekRequest: null,
  volume: 1,
  shuffle: false,
  repeat: 'off',
  autoplay: true,
  crossfadeSeconds: 0,
  leveling: true,
};

type PersistedPlayer = Pick<
  PlayerData,
  'volume' | 'shuffle' | 'repeat' | 'autoplay' | 'crossfadeSeconds' | 'leveling' | 'current' | 'queue' | 'index' | 'nextUp' | 'fromNextUp' | 'unshuffled' | 'context'
>;

let lastPersisted: PersistedPlayer | null = null;

/**
 * localStorage for the persist middleware that never throws (a full quota must not abort the
 * set() that triggered the write, and with it an engine handler), skips writes when no persisted
 * field changed, and stores only a window of a long queue.
 */
const playerStorage: PersistStorage<PersistedPlayer> = {
  getItem: (name) => {
    try {
      const raw = localStorage.getItem(name);
      return raw ? (JSON.parse(raw) as StorageValue<PersistedPlayer>) : null;
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    const state = value.state;
    if (shallowSame(state as unknown as Record<string, unknown>, lastPersisted as unknown as Record<string, unknown> | null)) return;
    lastPersisted = state;
    try {
      localStorage.setItem(name, JSON.stringify({ ...value, state: { ...state, ...windowQueue(state) } }));
    } catch {
      /* quota exceeded or storage unavailable: keep playing, the state just isn't saved */
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
    } catch {
      /* storage unavailable */
    }
  },
};

export const usePlayerStore = create<PlayerState>()(
  persist(
    (set, get) => ({
      ...initial,

      play: (tracks, startIndex = 0, context = null, entryIds) => {
        if (tracks.length === 0) return;
        const items = makeItems(tracks).map((it, i) => (entryIds?.[i] !== undefined ? { ...it, entryId: entryIds[i] } : it));
        const start = Math.min(Math.max(startIndex, 0), items.length - 1);
        const first = items[start] as QueueItem;
        const { shuffle, loadToken } = get();
        const queue = shuffle ? [first, ...shuffled(items.filter((i) => i !== first))] : items;
        set({
          queue,
          index: shuffle ? 0 : start,
          unshuffled: shuffle ? items : null,
          current: first,
          fromNextUp: false,
          context,
          playing: true,
          status: 'loading',
          loadToken: loadToken + 1,
        });
        get().fillAutoplay();
      },

      adopt: (tracks, index, context, playing, modes) => {
        if (tracks.length === 0) return;
        const items = makeItems(tracks);
        const at = Math.min(Math.max(index, 0), items.length - 1);
        const shuffle = modes?.shuffle ?? get().shuffle;
        set({
          queue: items,
          index: at,
          nextUp: [],
          current: items[at] as QueueItem,
          fromNextUp: false,
          unshuffled: shuffle ? items : null,
          context,
          shuffle,
          repeat: modes?.repeat ?? get().repeat,
          playing,
          status: 'loading',
          loadToken: get().loadToken + 1,
        });
      },

      playItem: (uid) => {
        const s = get();
        const nextUpIdx = s.nextUp.findIndex((i) => i.uid === uid);
        if (nextUpIdx >= 0) {
          set({
            current: s.nextUp[nextUpIdx] as QueueItem,
            nextUp: s.nextUp.slice(nextUpIdx + 1),
            fromNextUp: true,
            playing: true,
            status: 'loading',
            loadToken: s.loadToken + 1,
          });
          return;
        }
        const idx = s.queue.findIndex((i) => i.uid === uid);
        if (idx < 0) return;
        set({
          current: s.queue[idx] as QueueItem,
          index: idx,
          fromNextUp: false,
          playing: true,
          status: 'loading',
          loadToken: s.loadToken + 1,
        });
        get().fillAutoplay();
      },

      toggle: () => {
        const s = get();
        if (!s.current) return;
        set({ playing: !s.playing });
      },
      pause: () => set({ playing: false }),
      resume: () => {
        if (get().current) set({ playing: true });
      },

      next: (auto = false) => {
        const s = get();
        const r = resolveNext(s, auto);
        if (r) {
          set({ ...r, playing: true, status: 'loading', loadToken: s.loadToken + 1 });
          get().fillAutoplay();
          return;
        }
        // Nothing left: rewind and stop, then try autoplay.
        set({ playing: false, seekRequest: { position: 0, id: ++seekCounter } });
        if (s.autoplay && s.current) get().fillAutoplay(true);
      },

      prev: (force = false) => {
        const s = get();
        if (!s.current) return;
        const restart = () =>
          set({ seekRequest: { position: 0, id: ++seekCounter }, playing: true });
        const r = resolvePrev(s, force ? 0 : useProgress.getState().position);
        if (!r) return restart();
        set({ ...r, fromNextUp: false, playing: true, status: 'loading', loadToken: s.loadToken + 1 });
      },

      seek: (seconds) => {
        if (!get().current) return;
        set({ seekRequest: { position: Math.max(0, seconds), id: ++seekCounter } });
      },

      playNext: (tracks, uids) => {
        if (tracks.length === 0) return;
        const s = get();
        if (!s.current) return get().play(tracks, 0, null);
        set({ nextUp: [...makeItems(tracks, uids), ...s.nextUp] });
      },

      addToQueue: (tracks, uids) => {
        if (tracks.length === 0) return;
        const s = get();
        if (!s.current) return get().play(tracks, 0, null);
        set({ nextUp: [...s.nextUp, ...makeItems(tracks, uids)] });
      },

      removeFromQueue: (uid) => {
        const s = get();
        if (s.nextUp.some((i) => i.uid === uid)) {
          set({ nextUp: s.nextUp.filter((i) => i.uid !== uid) });
          return;
        }
        const idx = s.queue.findIndex((i) => i.uid === uid);
        if (idx < 0 || (idx === s.index && !s.fromNextUp)) return;
        set({
          queue: s.queue.filter((i) => i.uid !== uid),
          index: idx < s.index ? s.index - 1 : s.index,
          unshuffled: s.unshuffled ? s.unshuffled.filter((i) => i.uid !== uid) : null,
        });
      },

      reorderNextUp: (items) => set({ nextUp: items }),
      reorderQueue: (upcoming) => {
        const s = get();
        set({ queue: [...s.queue.slice(0, s.index + 1), ...upcoming] });
      },
      clearNextUp: () => set({ nextUp: [] }),
      replaceTrack: (uid, track) => {
        const s = get();
        const swap = (i: QueueItem) => (i.uid === uid ? { ...i, track } : i);
        set({
          queue: s.queue.map(swap),
          nextUp: s.nextUp.map(swap),
          unshuffled: s.unshuffled ? s.unshuffled.map(swap) : null,
          current: s.current ? swap(s.current) : null,
        });
      },
      // The loadToken bump makes the engine stop and forget the loaded track.
      resetSession: () =>
        set({
          queue: [],
          index: 0,
          nextUp: [],
          current: null,
          fromNextUp: false,
          unshuffled: null,
          context: null,
          playing: false,
          loadToken: get().loadToken + 1,
        }),

      setShuffle: (on) => {
        const s = get();
        if (on === s.shuffle) return;
        if (on) {
          const anchor = s.queue[s.index];
          if (!anchor) return set({ shuffle: true });
          set({
            shuffle: true,
            unshuffled: s.queue,
            queue: [anchor, ...shuffled(s.queue.filter((i) => i !== anchor))],
            index: 0,
          });
        } else {
          const original = s.unshuffled ?? s.queue;
          const anchorUid = s.queue[s.index]?.uid;
          const at = original.findIndex((i) => i.uid === anchorUid);
          set({ shuffle: false, queue: original, unshuffled: null, index: at >= 0 ? at : 0 });
        }
      },

      cycleRepeat: () => {
        const order: RepeatMode[] = ['off', 'all', 'one'];
        const cur = get().repeat;
        set({ repeat: order[(order.indexOf(cur) + 1) % order.length] as RepeatMode });
      },

      setVolume: (v) => set({ volume: Math.min(1, Math.max(0, v)) }),
      setAutoplay: (on) => {
        set({ autoplay: on });
        if (on) get().fillAutoplay();
      },
      setCrossfade: (seconds) => set({ crossfadeSeconds: Math.min(12, Math.max(0, Math.round(seconds))) }),
      setLeveling: (leveling) => set({ leveling }),
      setStatus: (status) => {
        if (get().status !== status) set({ status });
      },

      getUpcoming: (limit = 2) => {
        const s = get();
        return [...s.nextUp, ...s.queue.slice(s.index + 1)].slice(0, limit);
      },
      peekNext: () => resolveNext(get(), true)?.current ?? null,

      fillAutoplay: (playAfter = false) => {
        const s = get();
        if (!s.autoplay || !s.current || s.repeat === 'all') return;
        if (upcomingCount(s) > 0) return;
        if (autoplayFill && autoplayFill.queue === s.queue && autoplayFill.current === s.current) {
          if (playAfter) autoplayFill.playAfter = true;
          return;
        }
        // A fetch for an older queue may still be out; its reply is dropped when it lands.
        const req = { queue: s.queue, current: s.current, playAfter };
        autoplayFill = req;
        const seed = s.nextUp[s.nextUp.length - 1] ?? s.queue[s.queue.length - 1] ?? s.current;
        api
          .get<Track[]>(`/api/related/${encodeURIComponent(seed.track.videoId)}`)
          .then((related) => {
            if (autoplayFill !== req) return;
            autoplayFill = null;
            const cur = get();
            // The user played or changed something else while we waited: these tracks belong to the old queue.
            if (cur.queue !== req.queue || cur.current !== req.current) {
              // Same track, queue only reordered: an ended queue still wants to play on.
              get().fillAutoplay(req.playAfter && cur.current === req.current);
              return;
            }
            const known = new Set([...cur.queue, ...cur.nextUp].flatMap((i) => [i.track.id, i.track.videoId]));
            const fresh = related.filter((t) => !known.has(t.id));
            if (fresh.length === 0) return;
            const items = makeItems(fresh);
            set({
              queue: [...cur.queue, ...items],
              unshuffled: cur.unshuffled ? [...cur.unshuffled, ...items] : null,
            });
            if (req.playAfter && !get().playing) get().next(false);
          })
          .catch(() => {
            if (autoplayFill === req) autoplayFill = null;
          });
      },
    }),
    {
      name: 'bootleg-player',
      version: 1,
      storage: playerStorage,
      // Raw references: playerStorage skips the write when none changed (status, progress and
      // seek updates), so nothing here may build a new array or object.
      partialize: (s) => ({
        volume: s.volume,
        shuffle: s.shuffle,
        repeat: s.repeat,
        autoplay: s.autoplay,
        crossfadeSeconds: s.crossfadeSeconds,
        leveling: s.leveling,
        // Restored paused on launch: the engine loads the track on first play.
        current: s.current,
        queue: s.queue,
        index: s.index,
        nextUp: s.nextUp,
        fromNextUp: s.fromNextUp,
        unshuffled: s.unshuffled,
        context: s.context,
      }),
    },
  ),
);
