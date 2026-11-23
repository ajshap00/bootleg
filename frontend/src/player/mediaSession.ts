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
  set('play', () => store.getState().resume());
  set('pause', () => store.getState().pause());
  set('previoustrack', () => store.getState().prev());
  set('nexttrack', () => store.getState().next(false));
  set('seekto', (d) => {
    if (typeof d.seekTime === 'number') store.getState().seek(d.seekTime);
  });
  // No seekbackward/seekforward: when they are registered, iOS (lock screen, CarPlay) may show
  // +/-10 s buttons instead of previous/next track, like a video. Scrubbing still works via seekto.
  set('seekbackward', null);
  set('seekforward', null);

  const updatePosition = () => {
    const { duration, position } = useProgress.getState();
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
      artwork: art
        ? [96, 192, 256, 384, 512].map((n) => ({ src: art, sizes: `${n}x${n}`, type: 'image/jpeg' }))
        : [],
    });
  };

  updateMetadata();
  store.subscribe((s, p) => {
    if (s.current?.uid !== p.current?.uid) {
      updateMetadata();
      updatePosition();
    }
    if (s.playing !== p.playing || s.status !== p.status) {
      ms.playbackState = !s.current ? 'none' : s.playing ? 'playing' : 'paused';
      updatePosition();
    }
    if (s.seekRequest !== p.seekRequest) queueMicrotask(updatePosition);
  });
  // Duration arrives after metadata loads; position jumps are covered by seek above.
  let lastDuration = 0;
  useProgress.subscribe((s) => {
    if (s.duration !== lastDuration) {
      lastDuration = s.duration;
      updatePosition();
    }
  });
}
