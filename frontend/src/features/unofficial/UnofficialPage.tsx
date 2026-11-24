import { useEffect } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useUnofficialTape } from '../../api/queries';
import type { UnofficialTape } from '../../api/types';
import { playOrToggle, useIsPlayingNow } from '../../player/playSource';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { ExplicitBadge } from '../../ui/ExplicitBadge';
import { Button } from '../../ui/Button';
import { ShuffleToggle } from '../../player/ShuffleToggle';
import { CollapsingHeader } from '../../ui/CollapsingHeader';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { DownloadScope, useCollectionDownload } from '../downloads';
import { CollectionDownloadedMark } from '../downloads/DownloadedMark';
import { ActionMenu } from '../playlists/ActionMenu';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { TrackList } from '../tracks';
import { UnofficialSkeleton } from './UnofficialSkeleton';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

const CAPTION = 'Unofficial · pieced together from YouTube';

function Assembled({ tape, id }: { tape: UnofficialTape; id: string }) {
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const context: PlaybackContext = { kind: 'unofficial', label: tape.title, route: `/unofficial/${id}` };
  const empty = tape.tracks.length === 0;
  const explicit = tape.tracks.some((t) => t.explicit === true);
  const nowPlaying = useIsPlayingNow(context);
  const playAll = () => playOrToggle(tape.tracks.slice(), 0, context);
  const download = useCollectionDownload(
    () => ({
      kind: 'unofficial',
      id,
      title: tape.title,
      subtitle: tape.artist,
      artworkUrl: tape.artworkUrl,
      route: `/unofficial/${id}`,
      apiPath: `/api/unofficial/${encodeURIComponent(id)}`,
      tracks: tape.tracks,
    }),
    { disabled: empty },
  );
  const mark = <CollectionDownloadedMark downloadKey={download.key} check />;

  const actions = (
    <div className="mt-2 flex items-center justify-center gap-3 lg:justify-start">
      <Button variant="primary" size="lg" icon={nowPlaying ? 'pause' : 'play'} onClick={playAll} disabled={empty}>
        {nowPlaying ? 'Pause' : 'Play'}
      </Button>
      <ShuffleToggle disabled={empty} />
      {download.items.length > 0 && <ActionMenu items={download.items} title={tape.title} />}
    </div>
  );
  const meta = ['Mixtape', tape.year].filter(Boolean).join(' · ');

  return (
    <DownloadScope value={download.key}>
    <div>
      {desktop ? (
        <header className="flex items-end gap-8 px-8 pt-12 pb-8">
          <Artwork src={tape.artworkUrl} alt="" shape="lg" priority className="w-56 shadow-[0_24px_60px_rgb(0_0_0/0.5)] xl:w-64" />
          <div className="min-w-0 flex-1">
            <p className="text-caption font-semibold uppercase text-fg-2">Mixtape</p>
            <h1 className="mt-1 text-display font-extrabold text-balance text-fg">
              {tape.title}
              {explicit && <ExplicitBadge explicit size="md" className="ml-3 align-middle" />}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-body text-fg-2">
              <span className="font-semibold text-fg">{tape.artist}</span>
              {mark}
              {tape.year && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{tape.year}</span>
                </>
              )}
            </p>
            <p className="mt-1 text-caption text-fg-3">{CAPTION}</p>
            {actions}
          </div>
        </header>
      ) : (
        <CollapsingHeader
          title={tape.title}
          titleBadge={explicit ? <ExplicitBadge explicit size="md" /> : undefined}
          onBack={() => void navigate(-1)}
          artwork={<Artwork src={tape.artworkUrl} alt="" shape="lg" priority />}
        >
          <div className="flex flex-col items-center">
            <span className="inline-flex min-h-11 items-center font-semibold text-fg">{tape.artist}</span>
            <p className="flex items-center gap-1.5 text-caption text-fg-2">
              {mark}
              {meta}
            </p>
            <p className="text-caption text-fg-3">{CAPTION}</p>
            {actions}
          </div>
        </CollapsingHeader>
      )}

        <TrackList tracks={tape.tracks} context={context} numbered className="px-1 lg:px-5" />

      {tape.missing.length > 0 && (
        <section className="flex flex-col gap-1 px-4 pt-6 pb-8 lg:px-8">
          <h2 className="flex min-h-11 items-end text-heading font-bold text-fg-2">Not found on YouTube</h2>
          <ul className="flex flex-col">
            {tape.missing.map((t, i) => (
              <li key={`${t}:${i}`} className="flex min-h-11 items-center truncate text-body text-fg-3">
                {t}
              </li>
            ))}
          </ul>
        </section>
      )}
      {download.sheet}
    </div>
    </DownloadScope>
  );
}

/** /unofficial/:id. Redirects to the album or mixtape page when the tape turns out to be there. */
export function UnofficialPage() {
  const { id } = useParams<{ id: string }>();
  const q = useUnofficialTape(id);
  const navigate = useNavigate();
  const art = (useLocation().state as { art?: string } | null)?.art;
  const tape = q.data;
  useDocumentTitle(tape?.title);

  useEffect(() => {
    if (tape?.status === 'streaming' && tape.albumBrowseId) void navigate(`/album/${tape.albumBrowseId}`, { replace: true });
    else if (tape?.status === 'video' && tape.videoId) void navigate(`/mixtape/${tape.videoId}`, { replace: true });
  }, [tape, navigate]);

  if (q.isError) return <ErrorState title="Couldn't load this tape" kind="tape" error={q.error} onRetry={() => void q.refetch()} />;
  if (!tape || tape.status === 'streaming' || tape.status === 'video') {
    return <UnofficialSkeleton artworkUrl={art} />;
  }
  if (tape.status === 'not_found') {
    const search = `${tape.artist} ${tape.title}`.trim();
    return (
      <EmptyState
        icon="search"
        title="Couldn't find this tape on YouTube"
        description={`${tape.title} by ${tape.artist} isn't available here.`}
        action={
          <Button variant="primary" onClick={() => void navigate(`/search?q=${encodeURIComponent(search)}`)}>
            Search YouTube
          </Button>
        }
      />
    );
  }
  return <Assembled key={tape.id} tape={tape} id={id ?? tape.id} />;
}
