// "End of track" sleep timer (src/player/sleepTimer.ts). Run: npm test
import './env/player.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Track } from '../src/api/types.ts';

const t = (id: string) => ({ id, videoId: id, title: id, artist: 'x', duration: 200 }) as Track;

test('End of track: pressing Next stops the timer and pauses the new track', async () => {
  const { usePlayerStore } = await import('../src/player/store.ts');
  const { useSleepTimer } = await import('../src/player/sleepTimer.ts');
  const s = () => usePlayerStore.getState();
  s().setAutoplay(false);
  s().play([t('A'), t('B'), t('C')], 0);
  useSleepTimer.getState().startEndOfTrack();
  assert.equal(useSleepTimer.getState().mode?.kind, 'track');
  // Distinct paused states: zustand hands a nested update's state to the outer listeners too.
  const paused = new Set<object>();
  const unsub = usePlayerStore.subscribe((now, prev) => {
    if (prev.playing && !now.playing) paused.add(now);
  });
  s().next(false); // threw "Maximum call stack size exceeded" before the fix
  unsub();
  assert.equal(s().current?.track.id, 'B');
  assert.equal(s().playing, false);
  assert.equal(paused.size, 1);
  assert.equal(useSleepTimer.getState().mode, null);
  // Disarmed: later track changes play on.
  s().play([t('D')], 0);
  assert.equal(s().playing, true);
});
