import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { api } from '../../api/client';
import { queryClient } from '../../api/queryClient';
import { qk } from '../../api/queries';
import type { SpotifyHistoryImport, SpotifyImportPreview, YoutubeImport } from '../../api/types';
import { toast } from '../../ui/toast';
import { jobReduce, idleJobs, restoreJobs } from './jobState';
import type { HistoryJobKind, JobAction, JobKind, JobResults, Jobs } from './jobState';
import { useImportStore } from './importStore';
import { uploadFiles, uploadHistory } from './upload';
import { youtubeImportSummary } from './utils';
import { plural } from '../album/format';

interface JobsState {
  jobs: Jobs;
  apply: (a: JobAction) => void;
}

/** Quota or private-mode failures must not break an import: the job just stops surviving reloads. */
const safeStorage = createJSONStorage<{ jobs: Jobs }>(() => ({
  getItem: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* storage full or unavailable */
    }
  },
  removeItem: (k) => {
    try {
      localStorage.removeItem(k);
    } catch {
      /* storage unavailable */
    }
  },
}));

/** Lives at module level, so requests keep running (and results keep landing) when the page unmounts. */
export const useJobs = create<JobsState>()(
  persist(
    (set) => ({ jobs: idleJobs, apply: (a) => set((s) => ({ jobs: jobReduce(s.jobs, a) })) }),
    {
      name: 'bootleg-import-jobs',
      version: 1,
      storage: safeStorage,
      partialize: (s) => ({ jobs: s.jobs }),
      merge: (persisted, current) => {
        const jobs = (persisted as { jobs?: Jobs } | undefined)?.jobs;
        return { ...current, jobs: jobs ? restoreJobs(jobs) : current.jobs };
      },
    },
  ),
);

export const dismissJob = (kind: JobKind) => useJobs.getState().apply({ type: 'dismiss', kind });

/** Forget everything (sign-out): jobs and the pending review belong to the signed-in user. */
export function clearImportState(): void {
  useJobs.setState({ jobs: idleJobs });
  useImportStore.getState().clear();
}

let navigator: ((to: string) => void) | null = null;
/** App.tsx hands over the router so non-component code can open pages. */
export function setImportNavigator(fn: (to: string) => void): void {
  navigator = fn;
}

const onImportPage = () => window.location.pathname === '/import';

/** Open `to` right away if the user is still on the Import page; otherwise toast with an Open action. */
export function announce(message: string, to: string, openLabel: string, opts: { duration?: number } = {}): void {
  if (onImportPage() && navigator) {
    toast(message, opts);
    navigator(to);
    return;
  }
  toast(message, { duration: opts.duration ?? 8000, action: { label: openLabel, onClick: () => navigator?.(to) } });
}

function start(kind: JobKind, label: string): boolean {
  if (useJobs.getState().jobs[kind].status === 'running') return false;
  useJobs.getState().apply({ type: 'start', kind, label, now: Date.now() });
  return true;
}
const finish = <K extends JobKind>(kind: K, result: JobResults[K]) => useJobs.getState().apply({ type: 'done', kind, result, now: Date.now() });
const fail = (kind: JobKind, e: unknown) =>
  useJobs.getState().apply({ type: 'fail', kind, message: e instanceof Error ? e.message : 'Import failed. Try again.' });

export function runYoutubeImport(url: string): void {
  if (!start('youtube', url)) return;
  api
    .post<YoutubeImport>('/api/import/youtube', { url })
    .then((p) => {
      void queryClient.invalidateQueries({ queryKey: qk.playlists });
      finish('youtube', p);
      announce(youtubeImportSummary(p.name, p.trackCount, p.report), `/playlist/${p.id}`, 'Open', p.report.missing ? { duration: 8000 } : {});
    })
    .catch((e: unknown) => {
      fail('youtube', e);
      if (!onImportPage()) toast("Couldn't import the YouTube playlist", { action: { label: 'See why', onClick: () => navigator?.('/import') } });
    });
}

/** Spotify and Apple Music matches share the one review: only one may run at a time. */
export function otherMatchRunning(kind: 'spotify' | 'apple'): boolean {
  return useJobs.getState().jobs[kind === 'spotify' ? 'apple' : 'spotify'].status === 'running';
}

export function runSpotifyImport(file: File): void {
  if (otherMatchRunning('spotify') || !start('spotify', file.name)) return;
  const body = new FormData();
  body.append('file', file);
  api
    .post<SpotifyImportPreview>('/api/import/spotify', body)
    .then((preview) => {
      useImportStore.getState().setPreview(preview);
      finish('spotify', null);
      dismissJob('spotify'); // the preview in importStore is the result now
      if (!onImportPage()) toast(`Matched ${plural(preview.matches.length, 'song')}. Ready to review`, { duration: 8000, action: { label: 'Review', onClick: () => navigator?.('/import') } });
    })
    .catch((e: unknown) => {
      fail('spotify', e);
      if (!onImportPage()) toast("Couldn't match the Spotify playlist", { action: { label: 'See why', onClick: () => navigator?.('/import') } });
    });
}

export function runHistoryImport(files: File[]): void {
  runHistoryUpload('history', files);
}

const HISTORY_UPLOADS: Record<HistoryJobKind, { path: string; source: string }> = {
  history: { path: '/api/import/spotify-history', source: 'Spotify' },
  ytHistory: { path: '/api/import/youtube-history', source: 'YouTube Music' },
  appleHistory: { path: '/api/import/apple-history', source: 'Apple Music' },
};

/** Upload listening-history files for one source (Spotify, YouTube Music, Apple Music). */
export function runHistoryUpload(kind: HistoryJobKind, files: File[]): void {
  const { path, source } = HISTORY_UPLOADS[kind];
  if (!start(kind, files.length === 1 && files[0] ? files[0].name : `${files.length} files`)) return;
  const onProgress = (f: number) => useJobs.getState().apply({ type: 'progress', kind, progress: f });
  const upload = kind === 'history' ? uploadHistory(files, onProgress) : uploadFiles<SpotifyHistoryImport>(path, files, onProgress);
  upload
    .then((r: SpotifyHistoryImport) => {
      void queryClient.invalidateQueries({ queryKey: ['stats'] });
      void queryClient.invalidateQueries({ queryKey: ['history'] });
      finish(kind, r);
      if (!onImportPage()) toast(`${source} history imported`, { duration: 8000, action: { label: 'View', onClick: () => navigator?.('/import') } });
    })
    .catch((e: unknown) => {
      fail(kind, e);
      if (!onImportPage()) toast(`Couldn't import ${source} history`, { action: { label: 'See why', onClick: () => navigator?.('/import') } });
    });
}

export function runSoundcloudImport(url: string): void {
  if (!start('soundcloud', url)) return;
  api
    .post<YoutubeImport>('/api/import/soundcloud', { url })
    .then((p) => {
      void queryClient.invalidateQueries({ queryKey: qk.playlists });
      finish('soundcloud', p);
      announce(youtubeImportSummary(p.name, p.trackCount, p.report), `/playlist/${p.id}`, 'Open', p.report.missing ? { duration: 8000 } : {});
    })
    .catch((e: unknown) => {
      fail('soundcloud', e);
      if (!onImportPage()) toast("Couldn't import the SoundCloud playlist", { action: { label: 'See why', onClick: () => navigator?.('/import') } });
    });
}

/** Google Takeout playlist CSVs: one playlist per file. */
export function runYoutubeTakeoutImport(files: File[]): void {
  if (!start('ytPlaylists', files.length === 1 && files[0] ? files[0].name : `${files.length} files`)) return;
  const body = new FormData();
  for (const f of files) body.append('files', f);
  api
    .post<YoutubeImport[]>('/api/import/youtube-playlists', body)
    .then((list) => {
      void queryClient.invalidateQueries({ queryKey: qk.playlists });
      finish('ytPlaylists', list);
      const [first] = list;
      if (list.length === 1 && first) {
        announce(youtubeImportSummary(first.name, first.trackCount, first.report), `/playlist/${first.id}`, 'Open', first.report.missing ? { duration: 8000 } : {});
      } else if (!onImportPage()) {
        toast(`Imported ${plural(list.length, 'playlist')}`, { duration: 8000, action: { label: 'View', onClick: () => navigator?.('/import') } });
      }
    })
    .catch((e: unknown) => {
      fail('ytPlaylists', e);
      if (!onImportPage()) toast("Couldn't import the YouTube playlists", { action: { label: 'See why', onClick: () => navigator?.('/import') } });
    });
}

/** A Music app playlist export: matched like a Spotify CSV, then reviewed. */
export function runAppleImport(file: File): void {
  if (otherMatchRunning('apple') || !start('apple', file.name)) return;
  const body = new FormData();
  body.append('file', file);
  api
    .post<SpotifyImportPreview>('/api/import/apple', body)
    .then((preview) => {
      useImportStore.getState().setPreview(preview, 'apple');
      finish('apple', null);
      dismissJob('apple'); // the preview in importStore is the result now
      if (!onImportPage()) toast(`Matched ${plural(preview.matches.length, 'song')}. Ready to review`, { duration: 8000, action: { label: 'Review', onClick: () => navigator?.('/import') } });
    })
    .catch((e: unknown) => {
      fail('apple', e);
      if (!onImportPage()) toast("Couldn't match the Apple Music playlist", { action: { label: 'See why', onClick: () => navigator?.('/import') } });
    });
}
