import type { SpotifyMatch, Track } from '../../api/types';

export type Status = 'pending' | 'accepted' | 'skipped';

export interface Decision {
  status: Status;
  /** An alternative chosen by the user; overrides the automatic match. */
  pick: Track | null;
}

export type Decisions = Readonly<Record<number, Decision>>;

export type Action =
  | { type: 'set'; row: number; status: Status }
  | { type: 'pick'; row: number; track: Track }
  | { type: 'acceptHigh'; rows: readonly number[] }
  | { type: 'restore'; state: Decisions };

const PENDING: Decision = { status: 'pending', pick: null };

export function reduce(state: Decisions, a: Action): Decisions {
  switch (a.type) {
    case 'set':
      return { ...state, [a.row]: { ...(state[a.row] ?? PENDING), status: a.status } };
    case 'pick':
      return { ...state, [a.row]: { status: 'accepted', pick: a.track } };
    case 'acceptHigh': {
      const next = { ...state };
      for (const row of a.rows) next[row] = { ...(next[row] ?? PENDING), status: 'accepted' };
      return next;
    }
    case 'restore':
      return a.state;
  }
}

export const decisionOf = (d: Decisions, row: number): Decision => d[row] ?? PENDING;

export function effectiveTrack(m: SpotifyMatch, d: Decision): Track | null {
  return d.pick ?? m.match;
}

/** Low confidence (or no match) first, original order inside each group. */
export function sortForReview(matches: readonly SpotifyMatch[]): SpotifyMatch[] {
  const rank = (m: SpotifyMatch) => (m.needsReview || !m.match ? 0 : 1);
  return [...matches].sort((a, b) => rank(a) - rank(b) || a.row - b.row);
}

export function isHighConfidence(m: SpotifyMatch): boolean {
  return !!m.match && !m.needsReview;
}

/** Floor for starting accepted, on top of the server's review flag (local files are flagged up to 0.8). */
export const PRESELECT_AT = 0.7;

/** Only confident, unflagged matches start accepted; anything the server wants reviewed waits for the user. */
export function preselect(p: { matches: readonly SpotifyMatch[] }): Decisions {
  const out: Record<number, Decision> = {};
  for (const m of p.matches) if (isHighConfidence(m) && m.confidence >= PRESELECT_AT) out[m.row] = { status: 'accepted', pick: null };
  return out;
}

/** Disjoint counts for the summary line: every row is either matched or needs review, never both. */
export function reviewCounts(matches: readonly Pick<SpotifyMatch, 'match' | 'needsReview'>[]): { matched: number; review: number } {
  const review = matches.filter((m) => !m.match || m.needsReview).length;
  return { matched: matches.length - review, review };
}
