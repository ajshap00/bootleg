import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useCreatePlaylist } from '../../api/mutations';
import type { Mixtape, MixtapeEntry } from '../../api/types';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { cn } from '../../ui/cn';
import { COLLECTION_COVER, COLLECTION_HEADER, COLLECTION_TITLE, LIST_PAD } from '../../ui/collectionLayout';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { ExplicitBadge } from '../../ui/ExplicitBadge';
import { Button } from '../../ui/Button';
import { CollapsingHeader } from '../../ui/CollapsingHeader';
import { EmptyState } from '../../ui/EmptyState';
import { IconButton } from '../../ui/IconButton';
import { toast } from '../../ui/toast';
import { formatTotalDuration } from '../album/format';
import { useArtworkTint } from '../album/useArtworkTint';
import { TrackList, useTrackColumns } from '../tracks';
import { DownloadButton } from '../downloads';
import { useResetTracklist, useSaveTracklist, wholeTrack } from './api';
import { TracklistEditor } from './TracklistEditor';

const SOURCE_BADGE: Record<Mixtape['source'], string> = {
  chapters: 'Chapters',
  description: 'From description',
  manual: 'Edited',
  none: 'No tracklist',
};

export interface MixtapeViewProps {
  mixtape: Mixtape;
  route: string;
}

export function MixtapeView({ mixtape, route }: MixtapeViewProps) {
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const tint = useArtworkTint(mixtape.artworkUrl);
  const createPlaylist = useCreatePlaylist();
  const [editing, setEditing] = useState(false);
  const save = useSaveTracklist(mixtape.videoId);
  const reset = useResetTracklist(mixtape.videoId);

  const onSave = async (entries: MixtapeEntry[]) => {
    try {
      await save.mutateAsync(entries);
      toast('Tracklist saved');
      return true;
    } catch {
      return false; // hook already toasted; editor stays open with the draft
    }
  };
  const onReset = async () => {
    const previous = mixtape.entries;
    try {
      await reset.mutateAsync();
    } catch {
      return false;
    }
    toast('Reset to detected tracklist', {
      action: { label: 'Undo', onClick: () => save.mutate(previous) },
    });
    return true;
  };

  const none = mixtape.source === 'none' || mixtape.tracks.length === 0;
  const tracks = none ? [wholeTrack(mixtape)] : mixtape.tracks;
  const explicit = tracks.some((t) => t.explicit === true);
  // Segments rarely carry an album; show the column only when some do.
  const columns = useTrackColumns(tracks.some((t) => !!t.album));
  const context: PlaybackContext = { kind: 'mixtape', label: mixtape.title, route };
  const subtitle = [
    none ? 'Mixtape' : `Mixtape · ${tracks.length} tracks`,
    mixtape.duration > 0 ? formatTotalDuration(mixtape.duration) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const playAll = () => usePlayerStore.getState().play(tracks.slice(), 0, context);
  const shuffleAll = () => {
    const s = usePlayerStore.getState();
    s.setShuffle(true);
    s.play(tracks.slice(), Math.floor(Math.random() * tracks.length), context);
  };
  const saveAsPlaylist = () => {
    createPlaylist.mutate(
      { name: mixtape.title, tracks },
      { onSuccess: (p) => toast(`Saved "${p.name}" to playlists`, { action: { label: 'View', onClick: () => void navigate(`/playlist/${p.id}`) } }) },
    );
  };

  const badge = (
    <span className="inline-flex min-h-6 items-center rounded-full bg-surface-high px-2.5 text-caption font-semibold text-fg-2">
      {SOURCE_BADGE[mixtape.source]}
    </span>
  );

  const actions = (
    <div className="mt-2 flex flex-wrap items-center justify-center gap-2 lg:justify-start lg:gap-3">
      <Button variant="primary" size="lg" icon="play" onClick={playAll}>
        {none ? 'Play mixtape' : 'Play'}
      </Button>
      {!none && <IconButton icon="shuffle" label="Shuffle" variant="filled" className="size-12" onClick={shuffleAll} />}
      {!none && (
        <IconButton icon="plus" label="Save as playlist" variant="filled" className="size-12" onClick={saveAsPlaylist} disabled={createPlaylist.isPending} />
      )}
      <DownloadButton
        collection={() => ({
          kind: 'mixtape',
          id: mixtape.videoId,
          title: mixtape.title,
          subtitle: mixtape.artist,
          artworkUrl: mixtape.artworkUrl,
          route: `/mixtape/${mixtape.videoId}`,
          apiPath: `/api/mixtape/${encodeURIComponent(mixtape.videoId)}`,
          tracks,
        })}
      />
      <IconButton icon="edit" label="Edit tracklist" variant="filled" className="size-12" onClick={() => setEditing(true)} />
    </div>
  );

  const artist = <span className="inline-flex min-h-11 items-center font-semibold text-fg">{mixtape.artist}</span>;
  const art = <Artwork src={mixtape.artworkUrl} alt="" shape="lg" priority />;

  return (
    <div className="pb-8">
      {desktop ? (
        <header
          className={COLLECTION_HEADER}
          style={{ background: `linear-gradient(to bottom, rgb(${tint ?? 'var(--accent-rgb)'} / 0.38), transparent)` }}
        >
          <Artwork src={mixtape.artworkUrl} alt="" shape="lg" priority className={COLLECTION_COVER} />
          <div className="min-w-0 flex-1">
            <p className="text-caption font-semibold uppercase text-fg-2">Mixtape</p>
            <h1 className={cn(COLLECTION_TITLE, 'mt-1 font-extrabold text-balance text-fg')}>
              {mixtape.title}
              {explicit && <ExplicitBadge explicit size="md" className="ml-3 align-middle" />}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-body text-fg-2">
              {artist}
              <span aria-hidden="true">·</span>
              <span>{subtitle}</span>
              {badge}
            </p>
            {actions}
          </div>
        </header>
      ) : (
        <div style={tint ? ({ '--accent-rgb': tint } as React.CSSProperties) : undefined}>
          <CollapsingHeader title={mixtape.title} titleBadge={explicit ? <ExplicitBadge explicit size="md" /> : undefined} onBack={() => void navigate(-1)} artwork={art}>
            <div className="flex flex-col items-center">
              {artist}
              <p className="mb-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-caption text-fg-2">
                <span>{subtitle}</span>
                {badge}
              </p>
              {actions}
            </div>
          </CollapsingHeader>
        </div>
      )}

      {none ? (
        <EmptyState
          icon="clock"
          title="No tracklist found"
          description="We couldn't find chapters or timestamps in this video. Play it as one long track, or add the tracklist yourself."
          action={
            <div className="flex flex-wrap justify-center gap-3">
              <Button variant="primary" icon="play" onClick={playAll}>
                Play whole mixtape
              </Button>
              <Button variant="secondary" icon="plus" onClick={() => setEditing(true)}>
                Add tracklist
              </Button>
            </div>
          }
        />
      ) : (
        <TrackList tracks={tracks} context={context} numbered className={LIST_PAD} columns={columns} />
      )}

      <TracklistEditor
        mixtape={mixtape}
        open={editing}
        onClose={() => setEditing(false)}
        onSave={onSave}
        onReset={onReset}
        saving={save.isPending}
        resetting={reset.isPending}
      />
    </div>
  );
}
