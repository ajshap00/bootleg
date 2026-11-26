// Stream overlay pure helpers (src/overlay/options.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STALE_MS,
  hexToRgbTriplet,
  normalizeHex,
  overlayUrl,
  overlayVisible,
  parseOverlayOptions,
  positionAt,
  progressFraction,
  sourceSize,
  trackKey,
} from '../src/overlay/options.ts';
import type { OverlayNowPlaying } from '../src/overlay/options.ts';

const T = 'a'.repeat(43);

test('options: defaults', () => {
  assert.deepEqual(parseOverlayOptions(`?token=${T}`), {
    token: T, style: 'card', theme: 'dark', progress: true, hidePaused: false, accent: null, scale: 1,
  });
  assert.equal(parseOverlayOptions('').token, '');
});

test('options: every query value parsed, bad ones fall back', () => {
  const o = parseOverlayOptions(`?token=${T}&style=compact&theme=glass&progress=0&hidePaused=1&accent=%23F0A&scale=1.5`);
  assert.equal(o.style, 'compact');
  assert.equal(o.theme, 'glass');
  assert.equal(o.progress, false);
  assert.equal(o.hidePaused, true);
  assert.equal(o.accent, 'ff00aa');
  assert.equal(o.scale, 1.5);
  const bad = parseOverlayOptions(`?token=${T}&style=huge&theme=neon&accent=zzz&scale=-2`);
  assert.equal(bad.style, 'card');
  assert.equal(bad.theme, 'dark');
  assert.equal(bad.accent, null);
  assert.equal(bad.scale, 1);
  assert.equal(parseOverlayOptions('?scale=99').scale, 4);
  assert.equal(parseOverlayOptions('?progress=false').progress, false);
  assert.equal(parseOverlayOptions('?hidePaused=true').hidePaused, true);
});

test('hex helpers', () => {
  assert.equal(normalizeHex('#abc'), 'aabbcc');
  assert.equal(normalizeHex('A1B2C3'), 'a1b2c3');
  assert.equal(normalizeHex('#12345'), null);
  assert.equal(hexToRgbTriplet('ff5470'), '255 84 112');
});

test('overlayUrl round-trips and leaves defaults out', () => {
  const base = parseOverlayOptions(`?token=${T}`);
  assert.equal(overlayUrl('http://127.0.0.1:8000/', base), `http://127.0.0.1:8000/overlay?token=${T}`);
  const custom = { ...base, style: 'minimal' as const, theme: 'light' as const, progress: false, hidePaused: true, accent: '00ff00', scale: 2 };
  const url = overlayUrl('https://box.tail.ts.net', custom);
  assert.deepEqual(parseOverlayOptions(new URL(url).search), custom);
  assert.equal(overlayUrl('', base), `/overlay?token=${T}`);
});

test('source sizes per style, scaled', () => {
  assert.deepEqual(sourceSize({ style: 'card', scale: 1 }), { width: 420, height: 110 });
  assert.deepEqual(sourceSize({ style: 'compact', scale: 1 }), { width: 320, height: 72 });
  assert.deepEqual(sourceSize({ style: 'minimal', scale: 1 }), { width: 420, height: 40 });
  assert.deepEqual(sourceSize({ style: 'card', scale: 1.5 }), { width: 630, height: 165 });
});

const np = (over: Partial<OverlayNowPlaying> = {}): OverlayNowPlaying => ({
  playing: true, title: 'Song', artist: 'Artist', artworkUrl: '/a', durationMs: 200_000, positionMs: 10_000,
  rate: 1, updatedAt: 0, serverTime: 0, ...over,
});

test('position: counts on from receipt while playing, holds while paused or buffering', () => {
  assert.equal(positionAt(np(), 1000, 3500), 12_500);
  assert.equal(positionAt(np({ playing: false }), 1000, 9000), 10_000);
  assert.equal(positionAt(np({ rate: 0 }), 1000, 9000), 10_000);
  assert.equal(positionAt(np({ positionMs: 199_000 }), 0, 60_000), 200_000); // clamped to duration
  assert.equal(positionAt(np(), 5000, 4000), 10_000); // clock went backwards: no negative time
  assert.equal(progressFraction(np({ positionMs: 50_000 }), 0, 0), 0.25);
  assert.equal(progressFraction(np({ durationMs: 0 }), 0, 0), 0);
});

test('trackKey: same song same key; empty when nothing plays', () => {
  assert.equal(trackKey(np()), trackKey(np({ positionMs: 99 })));
  assert.notEqual(trackKey(np()), trackKey(np({ title: 'Other' })));
  assert.equal(trackKey({ playing: false, serverTime: 0 }), '');
  assert.equal(trackKey(null), '');
});

test('visibility rules', () => {
  const now = 10 * STALE_MS;
  const v = (over: Partial<Parameters<typeof overlayVisible>[1]> = {}, hidePaused = false) =>
    overlayVisible({ hidePaused }, { np: np(), lastMessageAt: now, pausedSince: null, now, ...over });
  assert.equal(v(), true);
  assert.equal(v({ np: null }), false);
  assert.equal(v({ np: { playing: false, serverTime: 0 } }), false); // nothing loaded
  assert.equal(v({ lastMessageAt: now - STALE_MS - 1 }), false); // no updates for 5 minutes
  assert.equal(v({ np: np({ playing: false }), pausedSince: now - 1000 }), true);
  assert.equal(v({ np: np({ playing: false }), pausedSince: now - 1000 }, true), false); // hidePaused
  assert.equal(v({ np: np({ playing: false }), pausedSince: now - STALE_MS - 1 }), false); // paused 5 minutes
});
