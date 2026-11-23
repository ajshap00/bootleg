import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../../ui/Button';
import { toast } from '../../ui/toast';
import { useImportYoutube } from './api';
import { ProgressBar } from './ProgressBar';
import { validatePlaylistUrl, youtubeImportSummary } from './utils';

export function YoutubeImportCard() {
  const navigate = useNavigate();
  const imp = useImportYoutube();
  const [url, setUrl] = useState('');
  const [touched, setTouched] = useState(false);

  const problem = validatePlaylistUrl(url);
  const ready = url.trim().length > 0 && !problem;
  const shownProblem = touched ? problem : null;

  const submit = () => {
    if (!ready || imp.isPending) return;
    imp.mutate(url.trim(), {
      onSuccess: (p) => {
        toast(youtubeImportSummary(p.name, p.trackCount, p.report), p.report.missing ? { duration: 8000 } : {});
        void navigate(`/playlist/${p.id}`);
      },
    });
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
          disabled={imp.isPending}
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
          {shownProblem ?? (imp.isError ? imp.error.message : '')}
        </p>
      </div>
      {imp.isPending && <ProgressBar label="Importing playlist… this can take a moment for long playlists." />}
      <div className="flex justify-end">
        <Button type="submit" variant="accent" icon="plus" className="disabled:bg-surface disabled:text-fg-3 disabled:opacity-100" loading={imp.isPending} disabled={!ready}>
          Import
        </Button>
      </div>
    </form>
  );
}
