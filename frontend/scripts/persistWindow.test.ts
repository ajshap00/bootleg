// Unit tests for the persisted queue window (src/player/persistWindow.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PERSIST_QUEUE_MAX, shallowSame, windowQueue } from '../src/player/persistWindow.ts';

const items = (n: number, prefix = 'q') => Array.from({ length: n }, (_, i) => ({ uid: `${prefix}${i}` }));

test('a short queue is kept as is', () => {
  const s = { queue: items(10), index: 4, nextUp: [], unshuffled: null };
  assert.equal(windowQueue(s), s);
});

for (const index of [0, 250, 1000, 1999]) {
  test(`a long queue keeps the current entry at index ${index}`, () => {
    const queue = items(2000);
    const w = windowQueue({ queue, index, nextUp: [], unshuffled: null });
    assert.equal(w.queue.length, PERSIST_QUEUE_MAX);
    assert.equal(w.queue[w.index]?.uid, queue[index]?.uid);
  });
}

test('the window keeps history before the current entry and the rest after it', () => {
  const queue = items(2000);
  const w = windowQueue({ queue, index: 1000, nextUp: [], unshuffled: null });
  assert.equal(w.index, 100);
  assert.equal(w.queue[0]?.uid, 'q900');
});

test('unshuffled keeps exactly the entries the window kept, in its own order', () => {
  const queue = items(1000);
  const unshuffled = queue.slice().reverse();
  const w = windowQueue({ queue, index: 0, nextUp: [], unshuffled });
  const kept = new Set(w.queue.map((i) => i.uid));
  assert.equal(w.unshuffled?.length, kept.size);
  assert.ok(w.unshuffled?.every((i) => kept.has(i.uid)));
  assert.equal(w.unshuffled?.[0]?.uid, 'q499');
});

test('a huge Next Up keeps its head', () => {
  const w = windowQueue({ queue: items(3), index: 0, nextUp: items(800, 'n'), unshuffled: null });
  assert.equal(w.nextUp.length, PERSIST_QUEUE_MAX);
  assert.equal(w.nextUp[0]?.uid, 'n0');
  assert.equal(w.queue.length, 3);
});

test('shallowSame compares values by reference', () => {
  const queue = items(2);
  assert.ok(shallowSame({ queue, volume: 1 }, { queue, volume: 1 }));
  assert.ok(!shallowSame({ queue, volume: 1 }, { queue: queue.slice(), volume: 1 }));
  assert.ok(!shallowSame({ queue }, null));
});
