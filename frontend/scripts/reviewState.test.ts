// Unit tests for src/features/imports/reviewState.ts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SpotifyMatch, Track } from '../src/api/types.ts';
import { preselect, reviewCounts } from '../src/features/imports/reviewState.ts';

const track = { id: 'v' } as Track;
const m = (row: number, confidence: number, needsReview: boolean, match: Track | null = track) =>
  ({ row, confidence, needsReview, match }) as SpotifyMatch;

test('summary counts are disjoint', () => {
  // Two rows: one confident, one matched but flagged. Not "2 matched, 1 need review".
  assert.deepEqual(reviewCounts([m(0, 0.95, false), m(1, 0.45, true)]), { matched: 1, review: 1 });
  assert.deepEqual(reviewCounts([m(0, 0, true, null)]), { matched: 0, review: 1 });
});

test('only confident, unflagged matches start accepted', () => {
  const d = preselect({ matches: [m(0, 0.95, false), m(1, 0.45, true), m(2, 0.75, true), m(3, 0.9, false, null)] });
  assert.deepEqual(Object.keys(d), ['0']);
});
