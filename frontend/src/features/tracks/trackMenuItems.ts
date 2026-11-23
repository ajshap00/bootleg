import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router';
import { useToggleLike } from '../../api/mutations';
import { useIsLiked } from '../../api/queries';
import type { Track } from '../../api/types';
import { useUiStore } from '../../layout/uiStore';
import { queueActions } from '../../player/connect';
import { useNowPlayingUi } from '../../player/nowPlayingStore';
import { usePlayerStore } from '../../player/store';
import { artistRoute, resolveArtistRoute, titleRoute } from '../../player/trackLinks';
import type { ContextMenuItem } from '../../ui/ContextMenu';
import { toast } from '../../ui/toast';
import { pickerStore } from '../playlists/pickerStore';
import { shareStore } from '../shares/shareStore';
import { editDetailsStore } from './editDetails';

/**
 * Append to the queue (after Next Up) with an Undo toast; while another device plays, to its queue.
 * With nothing loaded, it starts playback instead.
 */
export function addToQueueWithUndo(track: Track): void {
  const uid = queueActions.add([track])?.[0];
  if (uid) toast('Added to queue', { action: { label: 'Undo', onClick: () => queueActions.remove(uid) } });
}

/** Public link for a track, or null when the source has no stable URL (SoundCloud, Spotify imports). */
function trackLink(track: Track): string | null {
  if (track.source !== 'ytmusic' && track.source !== 'youtube') return null;
  const id = track.parentVideoId ?? track.videoId;
  if (track.segmentStart != null) return `https://www.youtube.com/watch?v=${id}&t=${Math.floor(track.segmentStart)}`;
  return track.source === 'ytmusic' ? `https://music.youtube.com/watch?v=${id}` : `https://www.youtube.com/watch?v=${id}`;
}

async function copyLink(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied');
  } catch {
    toast('Could not copy the link');
  }
}

async function shareLink(track: Track, url: string): Promise<void> {
  try {
    await navigator.share({ title: track.title, text: `${track.title} by ${track.artist}`, url });
  } catch {
    // Dismissed by the user, or blocked: nothing to report.
  }
}

export interface TrackMenuOptions {
  /** Queue entry when the row is shown in the queue view: adds "Remove from queue". */
  queueUid?: string;
  /** Set when the row is in one of the user's playlists: adds "Remove from this playlist". */
  onRemoveFromPlaylist?: () => void;
  onLike?: (track: Track) => void;
  liked?: boolean;
  onAddToPlaylist?: (track: Track) => void;
  onShare?: (track: Track) => void;
}

/** The actions for one song, used by every song row's "more" button, long-press and right-click. */
export function useTrackMenuItems(track: Track, opts: TrackMenuOptions = {}): ContextMenuItem[] {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const client = useQueryClient();
  const likedNow = useIsLiked(track.id);
  const { toggle } = useToggleLike();
  const isCurrent = usePlayerStore((s) => s.current?.track.id === track.id);
  const isPlayingEntry = usePlayerStore((s) => opts.queueUid !== undefined && s.current?.uid === opts.queueUid);

  const liked = opts.liked ?? likedNow;
  const album = titleRoute(track, null);
  const artist = artistRoute(track);
  const link = trackLink(track);
  const canShareLink = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const items: ContextMenuItem[] = [
    {
      label: 'Play Next',
      icon: 'next',
      onSelect: () => {
        queueActions.playNext([track]);
        toast('Playing next');
      },
    },
    { label: 'Add to Queue', icon: 'queue', onSelect: () => addToQueueWithUndo(track) },
    {
      label: 'Add to Playlist…',
      icon: 'plus',
      onSelect: () => (opts.onAddToPlaylist ?? ((t: Track) => pickerStore.getState().open([t])))(track),
    },
  ];
  if (opts.onRemoveFromPlaylist) {
    items.push({ label: 'Remove from This Playlist', icon: 'close', danger: true, onSelect: opts.onRemoveFromPlaylist });
  }
  if (opts.queueUid && !isPlayingEntry) {
    const uid = opts.queueUid;
    items.push({ label: 'Remove from Queue', icon: 'close', danger: true, onSelect: () => queueActions.remove(uid) });
  }
  items.push({
    label: liked ? 'Unlike' : 'Like',
    icon: liked ? 'heart-filled' : 'heart',
    onSelect: () => (opts.onLike ?? toggle)(track),
  });
  // Lyrics follow playback, so the item is offered for the song that is playing only.
  if (isCurrent) {
    items.push({
      label: 'Show Lyrics',
      icon: 'lyrics',
      onSelect: () => {
        if (window.matchMedia('(min-width: 1024px)').matches) useUiStore.getState().openRightPanel('lyrics');
        else useNowPlayingUi.getState().openTo('lyrics');
      },
    });
  }
  if (album && album !== pathname) {
    items.push({ label: 'Go to Album', icon: 'disc', onSelect: () => goTo(album) });
  }
  if (artist !== pathname) {
    items.push({
      label: 'Go to Artist',
      icon: 'artist',
      onSelect: () => {
        if (artist) goTo(artist);
        else void resolveArtistRoute(client, track.artist).then(goTo);
      },
    });
  }
  items.push({ label: 'Edit Details…', icon: 'edit', onSelect: () => editDetailsStore.getState().open(track) });
  items.push({
    label: 'Share…',
    icon: 'share',
    onSelect: () => (opts.onShare ?? ((t: Track) => shareStore.getState().open('track', t)))(track),
  });
  if (link) {
    // The system share sheet (iOS) when there is one, plus a direct copy everywhere.
    if (canShareLink) items.push({ label: 'Share Link…', icon: 'share', onSelect: () => void shareLink(track, link) });
    items.push({ label: 'Copy Link', icon: 'link', onSelect: () => void copyLink(link) });
  }
  return items;

  function goTo(route: string) {
    // The menu may be open inside the Now Playing overlay (queue view); leave it so the page shows.
    useNowPlayingUi.getState().setOpen(false);
    void navigate(route);
  }
}

