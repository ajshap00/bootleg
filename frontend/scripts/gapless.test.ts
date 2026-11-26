// Unit tests for the gapless handoff timing (src/player/gapless.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP_GAPLESS_LEAD_S, GAPLESS_LEAD_S, gaplessLead, gaplessStep, keepMuted, silentWav } from '../src/player/gapless.ts';

test('nothing happens far from the end', () => {
  assert.deepEqual(gaplessStep(120), { kind: 'none' });
  assert.deepEqual(gaplessStep(20.5), { kind: 'none' });
});

test('the next track is preloaded in the last 20 s', () => {
  assert.deepEqual(gaplessStep(20), { kind: 'preload' });
  assert.deepEqual(gaplessStep(5), { kind: 'preload' });
});

test('close to the end the start is timed to land the lead before the end', () => {
  const step = gaplessStep(1);
  assert.equal(step.kind, 'schedule');
  assert.ok(step.kind === 'schedule' && Math.abs(step.inMs - (1 - GAPLESS_LEAD_S) * 1000) < 1e-6);
});

test('within the lead the next track starts', () => {
  assert.deepEqual(gaplessStep(GAPLESS_LEAD_S), { kind: 'start' });
  assert.deepEqual(gaplessStep(0.05), { kind: 'start' });
});

test('iOS keeps its 0.2 s lead; desktop starts the next track only ~20 ms early', () => {
  assert.equal(gaplessLead(true), 0.2);
  assert.ok(gaplessLead(false) <= 0.03);
  assert.equal(gaplessLead(false), DESKTOP_GAPLESS_LEAD_S);
  const step = gaplessStep(1, DESKTOP_GAPLESS_LEAD_S);
  assert.ok(step.kind === 'schedule' && Math.abs(step.inMs - 980) < 1e-6);
  assert.deepEqual(gaplessStep(0.1, DESKTOP_GAPLESS_LEAD_S), { kind: 'schedule', inMs: (0.1 - DESKTOP_GAPLESS_LEAD_S) * 1000 });
  assert.deepEqual(gaplessStep(0.02, DESKTOP_GAPLESS_LEAD_S), { kind: 'start' });
});

test('an ended or unknown position is left to the ended event', () => {
  assert.deepEqual(gaplessStep(0), { kind: 'none' });
  assert.deepEqual(gaplessStep(-1), { kind: 'none' });
  assert.deepEqual(gaplessStep(NaN), { kind: 'none' });
});

test('the silent source is a valid 8-bit PCM WAV of midpoint samples', () => {
  const url = silentWav();
  const bin = Buffer.from(url.replace('data:audio/wav;base64,', ''), 'base64');
  assert.equal(bin.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bin.toString('ascii', 8, 12), 'WAVE');
  assert.equal(bin.readUInt32LE(40), bin.length - 44);
  // Same format as YouTube's m4a audio, so a captured element's Web Audio source sees no format change.
  assert.equal(bin.readUInt16LE(22), 2);
  assert.equal(bin.readUInt32LE(24), 44100);
  assert.ok(bin.subarray(44).every((b) => b === 0x80));
});

test('only an idle element other than the current one is kept muted', () => {
  assert.equal(keepMuted({ current: true, paused: false, ended: false }), false);
  assert.equal(keepMuted({ current: true, paused: true, ended: false }), false); // paused by the user: shows paused
  assert.equal(keepMuted({ current: true, paused: true, ended: true }), false);
  assert.equal(keepMuted({ current: false, paused: false, ended: false }), false); // crossfade or gapless tail still sounding
  assert.equal(keepMuted({ current: false, paused: true, ended: false }), true); // old track left paused, or preloaded next
  assert.equal(keepMuted({ current: false, paused: true, ended: true }), true);
});
