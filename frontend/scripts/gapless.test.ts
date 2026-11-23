// Unit tests for the gapless handoff timing (src/player/gapless.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAPLESS_LEAD_S, gaplessStep, silentWav } from '../src/player/gapless.ts';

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
  assert.ok(bin.subarray(44).every((b) => b === 0x80));
});
