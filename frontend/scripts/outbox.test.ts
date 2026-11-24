// Unit tests for the history outbox list (src/player/outbox.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enqueue, entriesFor, isRetryable, parseOutbox, removeEntry } from '../src/player/outbox.ts';

const entry = (id: string) => ({ id, body: { position: 1 } });

test('enqueue appends and drops the oldest beyond the cap', () => {
  let list = enqueue([], entry('a'), 3);
  list = enqueue(list, entry('b'), 3);
  list = enqueue(list, entry('c'), 3);
  list = enqueue(list, entry('d'), 3);
  assert.deepEqual(list.map((e) => e.id), ['b', 'c', 'd']);
});

test('removeEntry removes only that id', () => {
  assert.deepEqual(removeEntry([entry('a'), entry('b')], 'a').map((e) => e.id), ['b']);
});

test('parseOutbox tolerates garbage', () => {
  assert.deepEqual(parseOutbox(null), []);
  assert.deepEqual(parseOutbox('not json'), []);
  assert.deepEqual(parseOutbox('{"id":"a"}'), []);
  assert.deepEqual(parseOutbox(JSON.stringify([entry('a'), { id: 1 }, null, { id: 'b' }])), [entry('a')]);
});

test('only unreachable-server failures are retried', () => {
  assert.ok(isRetryable(0));
  assert.ok(isRetryable(null));
  assert.ok(isRetryable(503));
  assert.ok(!isRetryable(401));
  assert.ok(!isRetryable(422));
});

test('entriesFor keeps only the given user\'s plays (unattributed ones are dropped)', () => {
  const list = [{ ...entry('a'), userId: 1 }, { ...entry('b'), userId: 2 }, entry('c')];
  assert.deepEqual(entriesFor(list, 1).map((e) => e.id), ['a']);
});

test('enqueue replaces a queued report of the same play', () => {
  const play = (id: string, playId: string, seconds: number) => ({ id, body: { playId, seconds } });
  let list = enqueue([], play('a', 'p1', 30));
  list = enqueue(list, play('b', 'p2', 5));
  list = enqueue(list, play('c', 'p1', 190));
  assert.deepEqual(list.map((e) => e.id), ['b', 'c']);
});
