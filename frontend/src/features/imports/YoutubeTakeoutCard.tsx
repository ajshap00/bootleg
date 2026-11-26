import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../../ui/Button';
import { FileDrop } from './FileDrop';
import { HistoryImport } from './HistoryImport';
import { dismissJob, runYoutubeTakeoutImport, useJobs } from './jobs';
import { ProgressBar } from './ProgressBar';
import { youtubeImportSummary } from './utils';

const MAX_BYTES = 5 * 1024 * 1024;

/** Google Takeout for YouTube and YouTube Music: playlist CSVs → playlists, watch history → play history. */
export function YoutubeTakeoutCard() {
  const navigate = useNavigate();
  const job = useJobs((s) => s.jobs.ytPlaylists);
  const running = job.status === 'running';
  const [problem, setProblem] = useState<string | null>(null);

  const take = (files: File[]) => {
    if (running || files.length === 0) return;
    const csvs = files.filter((f) => /\.csv$/i.test(f.name));
    if (csvs.length === 0) return setProblem('Choose the playlist .csv files from the Takeout playlists folder.');
    if (csvs.some((f) => f.size > MAX_BYTES)) return setProblem('A file is too large (5 MB max each).');
    setProblem(null);
    dismissJob('ytPlaylists');
    runYoutubeTakeoutImport(csvs);
  };

  const error = problem ?? (job.status === 'error' ? job.message : job.status === 'interrupted' ? 'Interrupted by a reload. Choose the files again.' : null);

  return (
    <div className="flex flex-col gap-4 rounded-lg bg-surface-high p-5">
      <div>
        <h2 className="text-heading font-bold text-fg">YouTube and YouTube Music (Google Takeout)</h2>
        <ol className="mt-3 flex list-decimal flex-col gap-1 pl-5 text-caption text-fg-2 marker:text-fg-3">
          <li>
            Open takeout.google.com, choose <span className="font-semibold text-fg">Deselect all</span>, then tick{' '}
            <span className="font-semibold text-fg">YouTube and YouTube Music</span>.
          </li>
          <li>
            Under <span className="font-semibold text-fg">Multiple formats</span>, set history to JSON, then export.
          </li>
          <li>When the email arrives, drop the files from the download below.</li>
        </ol>
      </div>

      <div className="flex flex-col gap-3">
        <div>
          <h3 className="text-body font-semibold text-fg">Playlists</h3>
          <p className="mt-1 text-caption text-fg-2">
            Drop the .csv files from the playlists folder. Each file becomes a playlist with its name.
          </p>
        </div>
        {running ? (
          <div className="flex flex-col gap-3 rounded-md border border-line bg-surface p-4">
            <p className="truncate text-body font-semibold text-fg">{job.label}</p>
            <ProgressBar label="Importing playlists… this can take a few minutes for long playlists." />
          </div>
        ) : job.status === 'done' ? (
          <div role="status" className="flex flex-col gap-3 rounded-md border border-line bg-surface p-4">
            {job.result.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2">
                <p className="min-w-0 text-body text-fg">{youtubeImportSummary(p.name, p.trackCount, p.report)}</p>
                <Button type="button" size="sm" variant="secondary" onClick={() => void navigate(`/playlist/${p.id}`)}>
                  Open
                </Button>
              </div>
            ))}
            <div className="flex justify-end">
              <Button type="button" variant="ghost" onClick={() => dismissJob('ytPlaylists')}>
                Dismiss
              </Button>
            </div>
          </div>
        ) : (
          <FileDrop
            accept=".csv,text/csv"
            multiple
            label="Choose YouTube playlist CSV files"
            title="Drop CSV files here or tap to choose"
            hint="One or more .csv files, up to 5 MB and 1000 videos each"
            onFiles={take}
          />
        )}
        {error && (
          <p role="alert" className="text-caption text-danger">
            {error}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <div>
          <h3 className="text-body font-semibold text-fg">Listening history</h3>
          <p className="mt-1 text-caption text-fg-2">
            Drop watch-history.json from the history folder, or the whole Takeout .zip. Only YouTube Music plays are imported.
          </p>
        </div>
        <HistoryImport
          kind="ytHistory"
          undoPath="/api/import/youtube-history"
          accept=".zip,.json,application/zip,application/json"
          accepted={/\.(zip|json)$/i}
          wrongFiles="Choose watch-history.json, or the Takeout .zip."
          dropLabel="Choose YouTube history files"
          dropHint="The Takeout .zip, or watch-history.json"
          other={['YouTube video or other row', 'YouTube videos or other rows']}
          undoText="Every play imported from YouTube Music is removed from your stats and history. Plays from BOOTLEG stay."
        />
      </div>
    </div>
  );
}
