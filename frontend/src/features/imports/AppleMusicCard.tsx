import { useState } from 'react';
import { FileDrop } from './FileDrop';
import { HistoryImport } from './HistoryImport';
import { otherMatchRunning, runAppleImport, useJobs } from './jobs';
import { ProgressBar } from './ProgressBar';

const MAX_BYTES = 5 * 1024 * 1024;

/** Apple Music: a Music app playlist export → review → playlist; the privacy export's play activity → play history. */
export function AppleMusicCard() {
  const job = useJobs((s) => s.jobs.apple);
  const running = job.status === 'running';
  const [problem, setProblem] = useState<string | null>(null);

  const take = (files: File[]) => {
    const file = files[0];
    if (!file || running) return;
    if (otherMatchRunning('apple')) return setProblem('Wait for the Spotify playlist to finish matching.');
    if (!/\.(txt|xml)$/i.test(file.name)) return setProblem('Choose a .txt or .xml file exported from the Music app.');
    if (file.size > MAX_BYTES) return setProblem('That file is too large (5 MB max).');
    setProblem(null);
    runAppleImport(file);
  };

  const error = problem ?? (job.status === 'error' ? job.message : job.status === 'interrupted' ? 'Interrupted by a reload. Choose the file again.' : null);

  return (
    <div className="flex flex-col gap-4 rounded-lg bg-surface-high p-5">
      <div>
        <h2 className="text-heading font-bold text-fg">Apple Music</h2>
      </div>

      <div className="flex flex-col gap-3">
        <div>
          <h3 className="text-body font-semibold text-fg">Playlist</h3>
          <p className="mt-1 text-caption text-fg-2">
            In the Music app (or iTunes) on a computer, select a playlist, then choose File → Library → Export Playlist and save it as
            text or XML. Drop the file here. You can review every match before anything is saved.
          </p>
        </div>
        {running ? (
          <div className="flex flex-col gap-3 rounded-md border border-line bg-surface p-4">
            <p className="truncate text-body font-semibold text-fg">{job.label}</p>
            <ProgressBar label="Matching songs on YouTube Music. Large playlists can take a few minutes, please keep this page open." />
          </div>
        ) : (
          <FileDrop
            accept=".txt,.xml,text/plain,text/xml,application/xml"
            label="Choose an Apple Music playlist file"
            title="Drop file here or tap to choose"
            hint=".txt or .xml, up to 5 MB, 1000 songs"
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
          <ol className="mt-1 flex list-decimal flex-col gap-1 pl-5 text-caption text-fg-2 marker:text-fg-3">
            <li>Go to privacy.apple.com and choose Request a copy of your data.</li>
            <li>
              Select <span className="font-semibold text-fg">Apple Media Services information</span> and submit (can take up to a week).
            </li>
            <li>Drop the downloaded .zip here, or Apple Music Play Activity.csv from inside it.</li>
          </ol>
        </div>
        <HistoryImport
          kind="appleHistory"
          undoPath="/api/import/apple-history"
          accept=".zip,.csv,application/zip,text/csv"
          accepted={/\.(zip|csv)$/i}
          wrongFiles="Choose the .zip from Apple, or Apple Music Play Activity.csv."
          dropLabel="Choose Apple Music history files"
          dropHint="The Apple .zip, or Apple Music Play Activity.csv"
          other={['other row', 'other rows']}
          undoText="Every play imported from Apple Music is removed from your stats and history. Plays from BOOTLEG stay."
        />
      </div>
    </div>
  );
}
