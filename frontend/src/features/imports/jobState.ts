import type { SpotifyHistoryImport, YoutubeImport } from '../../api/types';

export type JobKind = 'youtube' | 'spotify' | 'history' | 'soundcloud' | 'ytPlaylists' | 'ytHistory' | 'apple' | 'appleHistory';

export interface JobResults {
  youtube: YoutubeImport;
  /** The match preview itself lives in importStore. */
  spotify: null;
  history: SpotifyHistoryImport;
  soundcloud: YoutubeImport;
  /** One playlist per Takeout CSV. */
  ytPlaylists: YoutubeImport[];
  ytHistory: SpotifyHistoryImport;
  /** Like spotify: the preview lives in importStore. */
  apple: null;
  appleHistory: SpotifyHistoryImport;
}

/** Jobs that upload history files and report a SpotifyHistoryImport. */
export type HistoryJobKind = 'history' | 'ytHistory' | 'appleHistory';

export type Job<R> =
  | { status: 'idle' }
  | { status: 'running'; label: string; progress: number; startedAt: number }
  | { status: 'done'; label: string; result: R; finishedAt: number }
  | { status: 'error'; label: string; message: string }
  /** The page was reloaded while this ran: the request is gone. */
  | { status: 'interrupted'; label: string };

export type Jobs = { [K in JobKind]: Job<JobResults[K]> };

export const idleJobs: Jobs = {
  youtube: { status: 'idle' },
  spotify: { status: 'idle' },
  history: { status: 'idle' },
  soundcloud: { status: 'idle' },
  ytPlaylists: { status: 'idle' },
  ytHistory: { status: 'idle' },
  apple: { status: 'idle' },
  appleHistory: { status: 'idle' },
};

export type JobAction =
  | { type: 'start'; kind: JobKind; label: string; now: number }
  | { type: 'progress'; kind: JobKind; progress: number }
  | { type: 'done'; kind: JobKind; result: JobResults[JobKind]; now: number }
  | { type: 'fail'; kind: JobKind; message: string }
  | { type: 'dismiss'; kind: JobKind }
  /** After loading persisted state: a job that was running can never finish. */
  | { type: 'interruptRunning' };

/** Jobs loaded from storage: kinds missing from an older save start idle, running ones are interrupted. */
export function restoreJobs(saved: Partial<Jobs>): Jobs {
  return jobReduce({ ...idleJobs, ...saved }, { type: 'interruptRunning' });
}

function set<K extends JobKind>(s: Jobs, kind: K, job: Job<JobResults[K]>): Jobs {
  return { ...s, [kind]: job };
}

export function jobReduce(s: Jobs, a: JobAction): Jobs {
  if (a.type === 'interruptRunning') {
    let out = s;
    for (const kind of Object.keys(s) as JobKind[]) {
      const j = s[kind];
      if (j.status === 'running') out = { ...out, [kind]: { status: 'interrupted', label: j.label } };
    }
    return out;
  }
  const cur = s[a.kind];
  switch (a.type) {
    case 'start':
      if (cur.status === 'running') return s;
      return set(s, a.kind, { status: 'running', label: a.label, progress: 0, startedAt: a.now });
    case 'progress':
      if (cur.status !== 'running') return s;
      return set(s, a.kind, { ...cur, progress: Math.max(0, Math.min(1, a.progress)) });
    case 'done': {
      if (cur.status !== 'running') return s;
      return { ...s, [a.kind]: { status: 'done', label: cur.label, result: a.result, finishedAt: a.now } };
    }
    case 'fail': {
      if (cur.status !== 'running') return s;
      return set(s, a.kind, { status: 'error', label: cur.label, message: a.message });
    }
    case 'dismiss':
      return set(s, a.kind, { status: 'idle' });
  }
}
