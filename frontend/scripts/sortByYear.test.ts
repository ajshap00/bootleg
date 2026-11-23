// Unit tests for sortByYear (src/features/cards/sortByYear.ts). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortByYear } from '../src/features/cards/sortByYear.ts';

const r = (id: string, year?: string | null) => ({ id, year });
const items = [r('a', '2015'), r('n1'), r('b', '2020'), r('c', '2010'), r('n2', null), r('d', '2020')];

test('newest first, undated last, stable', () => {
  assert.deepEqual(sortByYear(items, 'newest').map((x) => x.id), ['b', 'd', 'a', 'c', 'n1', 'n2']);
});
test('oldest first, undated last', () => {
  assert.deepEqual(sortByYear(items, 'oldest').map((x) => x.id), ['c', 'a', 'b', 'd', 'n1', 'n2']);
});
