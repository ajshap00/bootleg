import { getEngine } from './engine';
import { useProgress } from './progress';
import { usePlayerStore } from './store';

const abs = (url: string) => new URL(url, window.location.origin).href;

let started = false;

/** Keep the OS media controls (lock screen, headset, media keys) in sync with the store. */
export function startMediaSession(): void {
  if (started || !('mediaSession' in navigator)) return;
  started = true;
  const ms = navigator.mediaSession;
  const store = usePlayerStore;

  const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
    try {
      ms.setActionHandler(action, handler);
    } catch {
      /* action unsupported in this browser */
    }
  };
  // Idempotent. iOS WebKit can drop or reset handlers when an <audio> element gets a new src or
  // starts playing, and then falls back to its default (+/-10 s skip) buttons on the lock screen
  // and CarPlay. So this runs at start, on every track change and on every play/playing/
  // loadedmetadata of any audio element (crossfade uses two).
  const registerHandlers = () => {
    // Through the engine: it acts even when the store already agrees but the element does not.
    set('play', () => getEngine().setPlaying(true));
    set('pause', () => getEngine().setPlaying(false));
    set('previoustrack', () => store.getState().prev());
    set('nexttrack', () => store.getState().next(false));
    set('seekto', (d) => {
      if (typeof d.seekTime === 'number') store.getState().seek(d.seekTime);
    });
    // Never seekbackward/seekforward: when they are registered, iOS (lock screen, CarPlay) shows
    // +/-10 s buttons instead of previous/next track, like a video. Scrubbing still works via seekto.
    set('seekbackward', null);
    set('seekforward', null);
  };
  registerHandlers();

  const updatePosition = (live?: number) => {
    const { duration } = useProgress.getState();
    const position = live ?? useProgress.getState().position;
    if (!(duration > 0) || !Number.isFinite(duration)) return;
    try {
      ms.setPositionState({
        duration,
        position: Math.min(Math.max(position, 0), duration),
        playbackRate: 1,
      });
    } catch {
      /* ignore invalid state */
    }
  };

  const updateMetadata = () => {
    const track = store.getState().current?.track;
    if (!track) {
      ms.metadata = null;
      return;
    }
    const art = track.artworkUrl ? abs(track.artworkUrl) : null;
    ms.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album ?? '',
      // No `type`: the image proxy may serve webp or png as well as jpeg; a wrong type can make iOS skip it.
      artwork: art ? [96, 192, 256, 384, 512].map((n) => ({ src: art, sizes: `${n}x${n}` })) : [],
    });
  };

  const updatePlaybackState = () => {
    const s = store.getState();
    ms.playbackState = !s.current ? 'none' : s.playing ? 'playing' : 'paused';
  };

  // A track restored from the last launch shows on the lock screen at its saved spot, paused.
  updateMetadata();
  updatePosition();
  if (store.getState().current) updatePlaybackState();
  store.subscribe((s, p) => {
    if (s.current?.uid !== p.current?.uid) {
      updateMetadata();
      updatePosition();
      registerHandlers();
    }
    if (s.playing !== p.playing || s.status !== p.status) {
      updatePlaybackState();
      updatePosition();
    }
    if (s.seekRequest !== p.seekRequest) queueMicrotask(() => updatePosition());
  });
  // Duration arrives after metadata loads; position jumps are covered by seek above.
  let lastDuration = 0;
  useProgress.subscribe((s) => {
    if (s.duration !== lastDuration) {
      lastDuration = s.duration;
      updatePosition();
    }
  });

  // Media events do not bubble, but a capturing listener on the document sees them for every
  // element. Re-assert metadata too: iOS can clear it when the source changes.
  const onMediaEvent = (e: Event) => {
    if (!(e.target instanceof HTMLMediaElement)) return;
    registerHandlers();
    if (e.type === 'loadedmetadata') {
      updateMetadata();
      updatePosition();
    }
  };
  for (const type of ['play', 'playing', 'loadedmetadata']) document.addEventListener(type, onMediaEvent, true);

  // The current track's element started, paused or changed rate: re-send the state and the exact
  // position at once, so the lock screen and CarPlay never wait for the next periodic update.
  // A beat later: this capture listener runs before the engine's own handler updates the store.
  const onCurrentChange = (e: Event) => {
    if (!getEngine().isCurrentElement(e.target)) return;
    window.setTimeout(() => {
      if (!getEngine().isCurrentElement(e.target)) return;
      updatePlaybackState();
      updatePosition(getEngine().livePosition());
    }, 0);
  };
  for (const type of ['playing', 'pause', 'ratechange']) document.addEventListener(type, onCurrentChange, true);
}
