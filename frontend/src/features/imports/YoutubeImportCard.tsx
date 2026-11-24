import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../../ui/Button';
import { dismissJob, runYoutubeImport, useJobs } from './jobs';
import { ProgressBar } from './ProgressBar';
import { validatePlaylistUrl, youtubeImportSummary } from './utils';

export function YoutubeImportCard() {
  const navigate = useNavigate();
  const job = useJobs((s) => s.jobs.youtube);
  const running = job.status === 'running';
  const [url, setUrl] = useState('');
  const [touched, setTouched] = useState(false);

  const problem = validatePlaylistUrl(url);
  const ready = url.trim().length > 0 && !problem;
  const shownProblem = touched ? problem : null;

  const submit = () => {
    if (!ready || running) return;
    dismissJob('youtube');
    runYoutubeImport(url.trim());
  };

  return (
    <form
      className="flex flex-col gap-4 rounded-lg bg-surface-high p-5"
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        submit();
      }}
    >
      <div>
        <h2 className="text-heading font-bold text-fg">YouTube playlist</h2>
        <p className="mt-1 text-caption text-fg-2">Paste a YouTube or YouTube Music playlist link.</p>
      </div>
      <div className="flex flex-col gap-2">
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => setTouched(true)}
          disabled={running}
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://music.youtube.com/playlist?list=…"
          aria-label="Playlist link"
          aria-invalid={!!shownProblem}
          aria-describedby="yt-import-msg"
          className="min-h-12 w-full rounded-md border border-line bg-surface px-4 text-[16px] text-fg outline-none placeholder:text-fg-3 focus:border-accent aria-[invalid=true]:border-danger disabled:opacity-60"
        />
        <p id="yt-import-msg" role="alert" className="min-h-[17px] text-caption text-danger">
          {shownProblem ?? (job.status === 'error' ? job.message : job.status === 'interrupted' ? 'Interrupted by a reload. Try again.' : '')}
        </p>
      </div>
      {job.status === 'done' && (
        <div role="status" className="flex flex-col gap-2 rounded-md border border-line bg-surface p-4">
          <p className="text-body text-fg">{youtubeImportSummary(job.result.name, job.result.trackCount, job.result.report)}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => dismissJob('youtube')}>
              Dismiss
            </Button>
            <Button type="button" variant="secondary" onClick={() => void navigate(`/playlist/${job.result.id}`)}>
              Open playlist
            </Button>
          </div>
        </div>
      )}
      {running && <ProgressBar label="Importing playlist… this can take a moment for long playlists." />}
      <div className="flex justify-end">
        <Button type="submit" variant="accent" icon="plus" className="disabled:bg-surface disabled:text-fg-3 disabled:opacity-100" loading={running} disabled={!ready}>
          Import
        </Button>
      </div>
    </form>
  );
}
