// Unit tests for src/features/imports/jobState.ts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SpotifyHistoryImport } from '../src/api/types.ts';
import { idleJobs, jobReduce, restoreJobs } from '../src/features/imports/jobState.ts';

const hist = { playsImported: 3 } as SpotifyHistoryImport;

test('start, progress, done', () => {
  let s = jobReduce(idleJobs, { type: 'start', kind: 'history', label: 'a.zip', now: 1 });
  s = jobReduce(s, { type: 'progress', kind: 'history', progress: 0.5 });
  assert.deepEqual(s.history, { status: 'running', label: 'a.zip', progress: 0.5, startedAt: 1 });
  s = jobReduce(s, { type: 'done', kind: 'history', result: hist, now: 9 });
  assert.deepEqual(s.history, { status: 'done', label: 'a.zip', result: hist, finishedAt: 9 });
  assert.equal(s.youtube.status, 'idle');
});

test('second start while running is ignored', () => {
  const a = jobReduce(idleJobs, { type: 'start', kind: 'youtube', label: 'u1', now: 1 });
  assert.equal(jobReduce(a, { type: 'start', kind: 'youtube', label: 'u2', now: 2 }), a);
});

test('fail then dismiss; late events are ignored when not running', () => {
  let s = jobReduce(idleJobs, { type: 'start', kind: 'spotify', label: 'x.csv', now: 1 });
  s = jobReduce(s, { type: 'fail', kind: 'spotify', message: 'boom' });
  assert.deepEqual(s.spotify, { status: 'error', label: 'x.csv', message: 'boom' });
  assert.equal(jobReduce(s, { type: 'progress', kind: 'spotify', progress: 1 }), s);
  assert.equal(jobReduce(s, { type: 'done', kind: 'spotify', result: null, now: 2 }), s);
  assert.equal(jobReduce(s, { type: 'dismiss', kind: 'spotify' }).spotify.status, 'idle');
});

test('progress is clamped', () => {
  let s = jobReduce(idleJobs, { type: 'start', kind: 'history', label: 'f', now: 1 });
  s = jobReduce(s, { type: 'progress', kind: 'history', progress: 4 });
  assert.equal(s.history.status === 'running' && s.history.progress, 1);
});

test('reload turns running jobs into interrupted and keeps finished ones', () => {
  let s = jobReduce(idleJobs, { type: 'start', kind: 'youtube', label: 'u', now: 1 });
  let h = jobReduce(idleJobs, { type: 'start', kind: 'history', label: 'h', now: 1 });
  h = jobReduce(h, { type: 'done', kind: 'history', result: hist, now: 2 });
  s = { ...s, history: h.history };
  const r = jobReduce(s, { type: 'interruptRunning' });
  assert.deepEqual(r.youtube, { status: 'interrupted', label: 'u' });
  assert.equal(r.history.status, 'done');
});

test('jobs saved before newer import kinds load with those kinds idle', () => {
  const old = { youtube: { status: 'running', label: 'u', progress: 0, startedAt: 1 }, spotify: { status: 'idle' }, history: { status: 'idle' } } as const;
  const r = restoreJobs(old);
  assert.deepEqual(r.youtube, { status: 'interrupted', label: 'u' });
  assert.equal(r.soundcloud.status, 'idle');
  assert.equal(r.ytHistory.status, 'idle');
  assert.equal(r.appleHistory.status, 'idle');
});