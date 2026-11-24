import { useRef, useState } from 'react';
import type { SpotifyHistoryImport } from '../../api/types';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Sheet } from '../../ui/Sheet';
import { cn } from '../../ui/cn';
import { toast } from '../../ui/toast';
import { useUndoSpotifyHistory } from './api';
import { dismissJob, runHistoryImport, useJobs } from './jobs';

const ACCEPTED = /\.(zip|json)$/i;

function formatDay(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** "1 play", "2 plays". */
function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex flex-col">
      <span className="tabular text-heading font-bold text-fg">{value.toLocaleString()}</span>
      <span className="text-caption text-fg-2">{label}</span>
    </div>
  );
}

function Summary({ result }: { result: SpotifyHistoryImport }) {
  const from = formatDay(result.range.from);
  const to = formatDay(result.range.to);
  const nothingNew = result.playsImported === 0;
  const skipsAdded = result.skipsAdded ?? 0;
  const heading = !nothingNew
    ? 'History imported'
    : skipsAdded > 0
      ? `${count(skipsAdded, 'skip')} added`
      : result.duplicates > 0
        ? 'Already imported — nothing new'
        : 'No plays to import';
  return (
    <div role="status" className="flex flex-col gap-4 rounded-md border border-line bg-surface p-4">
      <div className="flex items-center gap-2">
        <Icon name="check" size={18} className="text-success" />
        <p className="text-body font-semibold text-fg">{heading}</p>
      </div>
      {!nothingNew && (
        <div className="grid grid-cols-3 gap-3">
          <Stat value={result.playsImported} label={result.playsImported === 1 ? 'Play' : 'Plays'} />
          <Stat value={result.tracks} label={result.tracks === 1 ? 'Song' : 'Songs'} />
          <Stat value={result.artists} label={result.artists === 1 ? 'Artist' : 'Artists'} />
        </div>
      )}
      <div className="flex flex-col gap-1 text-caption text-fg-2">
        {from && to && (
          <p>
            {from} – {to}
          </p>
        )}
        {skipsAdded > 0 && !nothingNew && <p>{count(skipsAdded, 'skip')} added (plays under 30 s you skipped: they never count as streams)</p>}
        {skipsAdded > 0 && nothingNew && <p>Plays under 30 s you skipped. They never count as streams.</p>}
        <p>
          {count(result.playsSkippedShort, 'short play')} (under 30 s) left out
          {result.duplicates > 0 && ` · ${count(result.duplicates, 'play')} already imported`}
          {result.skippedOther > 0 && ` · ${count(result.skippedOther, 'podcast or other row', 'podcasts or other rows')} skipped`}
        </p>
      </div>
    </div>
  );
}

/** Spotify privacy-data download → real play history (stats, history list). */
export function SpotifyHistoryCard() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const job = useJobs((s) => s.jobs.history);
  const running = job.status === 'running';
  const progress = job.status === 'running' ? job.progress : 0;
  const result = job.status === 'done' ? job.result : null;
  const [confirmUndo, setConfirmUndo] = useState(false);
  const undo = useUndoSpotifyHistory();

  const take = (list: FileList | null | undefined) => {
    if (!list || running) return;
    const files = Array.from(list).filter((f) => ACCEPTED.test(f.name));
    if (files.length === 0) return setProblem('Choose the .zip from Spotify, or the .json files inside it.');
    setProblem(null);
    runHistoryImport(files);
  };

  const runUndo = () => {
    setConfirmUndo(false);
    undo.mutate(undefined, {
      onSuccess: (r) => {
        dismissJob('history');
        toast(`Removed ${count(r.removed, 'imported play')}`);
      },
      onError: (e) => toast(`Couldn't undo the import: ${e.message}`),
    });
  };

  const error = problem ?? (job.status === 'error' ? job.message : job.status === 'interrupted' ? 'Interrupted by a reload. Choose the files again.' : null);
  const pct = Math.round(progress * 100);

  return (
    <div className="flex flex-col gap-4 rounded-lg bg-surface-high p-5">
      <div>
        <h2 className="text-heading font-bold text-fg">Spotify listening history</h2>
        <p className="mt-1 text-caption text-fg-2">
          Bring your Spotify plays into Stats and History, with their original dates.
        </p>
        <ol className="mt-3 flex list-decimal flex-col gap-1 pl-5 text-caption text-fg-2 marker:text-fg-3">
          <li>In Spotify, open Account → Privacy settings → Download your data.</li>
          <li>
            Request <span className="font-semibold text-fg">Extended streaming history</span> (every year, can take up to 30 days)
            or <span className="font-semibold text-fg">Account data</span> (last year only, about 5 days).
          </li>
          <li>When the email arrives, drop the .zip here, or the .json files inside it.</li>
        </ol>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".zip,.json,application/zip,application/json"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          take(e.target.files);
          e.target.value = '';
        }}
      />
      {running ? (
        <div role="status" aria-live="polite" className="flex flex-col gap-2 rounded-md border border-line bg-surface p-4">
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-white/10"
            role="progressbar"
            aria-label="Upload progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <div className="h-full origin-left rounded-full bg-accent transition-transform duration-200" style={{ transform: `scaleX(${progress})` }} />
          </div>
          <p className="text-caption text-fg-2">
            {progress < 1 ? (
              <>
                Uploading… <span className="tabular text-fg-3">{pct}%</span>
              </>
            ) : (
              'Reading your plays…'
            )}
          </p>
        </div>
      ) : result ? (
        <>
          <Summary result={result} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmUndo(true)} loading={undo.isPending}>
              Undo import
            </Button>
            <Button variant="secondary" onClick={() => inputRef.current?.click()}>
              Import more
            </Button>
          </div>
        </>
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
            take(e.dataTransfer.files);
          }}
          aria-label="Choose Spotify history files"
          className={cn(
            'flex min-h-36 w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-4 text-center transition-colors',
            over ? 'border-accent bg-accent-soft' : 'border-line-strong hover:bg-white/5',
          )}
        >
          <Icon name="plus" size={26} className="text-fg-2" />
          <span className="text-body font-semibold text-fg">Drop files here or tap to choose</span>
          <span className="text-caption text-fg-3">The Spotify .zip, or one or more .json files</span>
        </Pressable>
      )}
      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
      <Sheet open={confirmUndo} onClose={() => setConfirmUndo(false)} title="Undo history import?">
        <div className="flex flex-col gap-3 px-5 pb-2">
          <p className="text-body text-fg-2">
            Every play imported from Spotify is removed from your stats and history. Plays from BOOTLEG stay.
          </p>
          <Button variant="danger" className="w-full" onClick={runUndo}>
            Remove imported plays
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
