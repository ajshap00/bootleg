import { useRef, useState } from 'react';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { otherMatchRunning, runSpotifyImport, useJobs } from './jobs';
import { ProgressBar } from './ProgressBar';

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 1000;

export function SpotifyImportCard() {
  const job = useJobs((s) => s.jobs.spotify);
  const running = job.status === 'running';
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const take = async (file: File | undefined) => {
    if (!file || running) return;
    if (otherMatchRunning('spotify')) return setProblem('Wait for the Apple Music playlist to finish matching.');
    if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') return setProblem('Choose a .csv file exported from Exportify.');
    if (file.size > MAX_BYTES) return setProblem('That file is too large (5 MB max).');
    const lines = (await file.text()).split(/\r?\n/).filter((l) => l.trim()).length;
    if (lines > MAX_ROWS + 1) return setProblem(`Max ${MAX_ROWS} songs per import.`);
    setProblem(null);
    runSpotifyImport(file);
  };

  const error = problem ?? (job.status === 'error' ? job.message : job.status === 'interrupted' ? 'Interrupted by a reload. Choose the file again.' : null);

  return (
    <div className="flex flex-col gap-4 rounded-lg bg-surface-high p-5">
      <div>
        <h2 className="text-heading font-bold text-fg">Spotify playlist</h2>
        <p className="mt-1 text-caption text-fg-2">
          Export a playlist as CSV with Exportify, then drop the file here. You can review every match before anything is saved.
        </p>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".csv,text/csv"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          void take(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {job.status === 'running' ? (
        <div className="flex flex-col gap-3 rounded-md border border-line bg-surface p-4">
          <p className="truncate text-body font-semibold text-fg">{job.label}</p>
          <ProgressBar label="Matching songs on YouTube Music. Large playlists can take a few minutes, please keep this page open." />
        </div>
      ) : (
        <Pressable
          pressScale={0.99}
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void take(e.dataTransfer.files[0]);
          }}
          aria-label="Choose a Spotify CSV file"
          className={cn(
            'flex min-h-36 w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-4 text-center transition-colors',
            over ? 'border-accent bg-accent-soft' : 'border-line-strong hover:bg-white/5',
          )}
        >
          <Icon name="plus" size={26} className="text-fg-2" />
          <span className="text-body font-semibold text-fg">Drop CSV here or tap to choose</span>
          <span className="text-caption text-fg-3">.csv, up to 5 MB, 1000 songs</span>
        </Pressable>
      )}
      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
