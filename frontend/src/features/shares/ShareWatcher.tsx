import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useShares } from '../../api/queries';
import { useConnectivity } from '../../api/connectivity';
import type { Share } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import { toast } from '../../ui/toast';
import { useMe } from '../auth/useMe';
import { diffNewShares, readNotified, shareMessage, writeNotified } from './notify';

const POLL_MS = 60_000;

function playShare(s: Share) {
  if (s.track) usePlayerStore.getState().play([s.track], 0, { kind: 'other', label: `Shared by ${s.from.username}`, route: '/shares' });
}

function canSystemNotify(): boolean {
  return typeof Notification !== 'undefined' && Notification.permission === 'granted';
}

/** System notification when the page is hidden and the user allowed them. Never throws. */
function systemNotify(s: Share, onClick: () => void) {
  if (!canSystemNotify() || !document.hidden) return;
  try {
    const n = new Notification(shareMessage(s), { body: s.track ? `${s.track.artist}` : 'Playlist', tag: `share-${s.id}` });
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  } catch {
    // Some browsers (Android Chrome) only allow notifications from a service worker.
  }
}

/**
 * App-wide: polls the share inbox (every minute while online, plus on focus) and announces shares
 * this device has not announced before, as a toast and, when the page is hidden, a system notification.
 * Mount once inside the signed-in shell.
 */
export function ShareWatcher() {
  const online = useConnectivity((s) => s.deviceOnline && s.serverReachable);
  const q = useShares({
    refetchInterval: online ? POLL_MS : false,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: online,
  });
  const userId = useMe().data?.id;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { refetch, data, isFetchedAfterMount, dataUpdatedAt } = q;

  // A desktop window regaining focus may not fire visibilitychange, and a hidden page without
  // notification permission defers its check until the page is visible again (see below).
  useEffect(() => {
    if (!online) return;
    const onFocus = () => void refetch();
    const onVisible = () => {
      if (!document.hidden) void refetch();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [online, refetch]);

  useEffect(() => {
    // Only a network answer counts: the persisted cache from last session must not seed or fire.
    if (!data || !isFetchedAfterMount || userId === undefined) return;
    // Hidden with no system notifications: a toast now would be missed, so wait for the page to show.
    if (document.hidden && !canSystemNotify()) return;
    const { fresh, next } = diffNewShares(data, readNotified(userId));
    // Record first, so a second tab or a re-run never announces the same share twice.
    writeNotified(userId, next);
    if (fresh.length === 0) return;
    const openInbox = () => void navigate('/shares');
    fresh.forEach((s) => systemNotify(s, s.track ? () => playShare(s) : openInbox));
    if (pathname === '/shares') return; // the inbox already shows them
    const [s] = fresh;
    if (fresh.length === 1 && s) {
      toast(shareMessage(s), {
        action: s.track ? { label: 'Play', onClick: () => playShare(s) } : { label: 'Open', onClick: openInbox },
      });
    } else {
      toast(`${fresh.length} new shares`, { action: { label: 'Open', onClick: openInbox } });
    }
    // Runs per fetched answer; pathname and navigate are read at that moment only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataUpdatedAt, isFetchedAfterMount, userId]);

  return null;
}
