// Unit tests for the prepare limiter (src/player/limit.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from '../src/player/limit.ts';

/** A task that settles when told to, recording when it started. */
function deferred(log: string[], name: string) {
  let settle!: (ok: boolean) => void;
  const task = () =>
    new Promise<void>((resolve, reject) => {
      log.push(name);
      settle = (ok) => (ok ? resolve() : reject(new Error(name)));
    });
  return { task, settle: (ok = true) => settle(ok) };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test('never runs more than max at a time, in queue order', async () => {
  const log: string[] = [];
  const limit = createLimiter(2);
  const tasks = ['a', 'b', 'c', 'd'].map((n) => deferred(log, n));
  for (const t of tasks) limit.run(t.task);
  assert.deepEqual(log, ['a', 'b']);
  tasks[1]!.settle();
  await tick();
  assert.deepEqual(log, ['a', 'b', 'c']);
  tasks[0]!.settle();
  await tick();
  assert.deepEqual(log, ['a', 'b', 'c', 'd']);
});

test('a failed or throwing task frees its slot', async () => {
  const log: string[] = [];
  const limit = createLimiter(1);
  const a = deferred(log, 'a');
  limit.run(a.task);
  limit.run(() => {
    log.push('b');
    throw new Error('b');
  });
  limit.run(() => void log.push('c'));
  assert.deepEqual(log, ['a']);
  a.settle(false);
  await tick();
  assert.deepEqual(log, ['a', 'b', 'c']);
});
