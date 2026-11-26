// Unit tests for the queue rows' swipe actions (src/player/queueRowSwipes.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queueRowSwipes } from '../src/player/queueRowSwipes.ts';

test('the playing row and read-only rows never swipe', () => {
  assert.deepEqual(queueRowSwipes('current', true, false), { add: false, remove: false });
  assert.deepEqual(queueRowSwipes('nextUp', false, true), { add: false, remove: false });
  assert.deepEqual(queueRowSwipes('rest', false, false), { add: false, remove: false });
});

test('Next Up rows only remove', () => {
  assert.deepEqual(queueRowSwipes('nextUp', true, true), { add: false, remove: true });
});

test('context rows remove, and add unless the song is already in Next Up', () => {
  assert.deepEqual(queueRowSwipes('rest', true, false), { add: true, remove: true });
  assert.deepEqual(queueRowSwipes('rest', true, true), { add: false, remove: true });
});
