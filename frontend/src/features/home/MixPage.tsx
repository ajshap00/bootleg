import { useMemo } from 'react';
import type { CSSProperties } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useCreatePlaylist } from '../../api/mutations';
import { useArtistImages } from '../../api/queries';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { ShuffleToggle } from '../../player/ShuffleToggle';
import { playOrToggle, useIsPlayingNow } from '../../player/playSource';
import { Button } from '../../ui/Button';
import { CollapsingHeader } from '../../ui/CollapsingHeader';
import { COLLECTION_COVER, COLLECTION_HEADER, COLLECTION_TITLE, LIST_PAD } from '../../ui/collectionLayout';
import { cn } from '../../ui/cn';
import { EmptyState } from '../../ui/EmptyState';
import { IconButton } from '../../ui/IconButton';
import { PressableLink } from '../../ui/Pressable';
import { toast } from '../../ui/toast';
import { useDocumentTitle } from '../../ui/useDocumentTitle';
import { formatTotalDuration, plural } from '../album/format';
import { useArtworkTint } from '../album/useArtworkTint';
import { TrackList, useTrackColumns } from '../tracks';
import { useForYou } from './api';
import type { ForYouMix } from './api';
import { MixCover } from './HomeCards';
import { mixArtistCandidates, mixBlurb, mixColor, mixContext, mixesOf, mixTitle, mixUpdatedAt, pickMixPhotos, updatedLabel } from './mixes';

/** /mix/:id — a For you mix, read from the (persisted) For you answer. */
export function MixPage() {
  const { id = '' } = useParams();
  const forYou = useForYou();
  const mixes = useMemo(() => mixesOf(forYou.data), [forYou.data]);
  const mix = mixes.find((m) => m.id === id);
  // All mixes' candidates, so the photo matches the one its home card picked.
  const images = useArtistImages(useMemo(() => mixArtistCandidates(mixes).flat(), [mixes])).data;
  const photo = useMemo(() => pickMixPhotos(mixes, images), [mixes, images]).get(id);
  useDocumentTitle(mix ? mixTitle(mix) : 'Mix');

  if (!mix) {
    if (forYou.isPending) return null;
    return (
      <EmptyState
        icon="queue"
        title="This mix isn't here anymore"
        description="Your mixes change as you listen. Find today's on the home page."
        action={
          <PressableLink to="/" className="inline-flex min-h-11 items-center font-semibold text-fg underline-offset-4 hover:underline">
            Go home
          </PressableLink>
        }
      />
    );
  }
  return <MixView key={mix.id} mix={mix} photo={photo} />;
}

function MixView({ mix, photo }: { mix: ForYouMix; photo: string | undefined }) {
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const createPlaylist = useCreatePlaylist();
  const title = mixTitle(mix);
  const tracks = mix.tracks;
  const context = mixContext(mix);
  const nowPlaying = useIsPlayingNow(context);
  const tint = useArtworkTint(photo ?? tracks.find((t) => t.artworkUrl)?.artworkUrl);
  const columns = useTrackColumns(tracks.some((t) => !!t.album));
  const seconds = tracks.reduce((s, t) => s + (t.duration || 0), 0);
  const subtitle = [mixBlurb(mix), plural(tracks.length, 'song'), seconds > 0 ? formatTotalDuration(seconds) : null].filter(Boolean).join(' · ');
  const updated = updatedLabel(mixUpdatedAt(mix));
  const color = mixColor(mix);

  const playAll = () => playOrToggle(tracks.slice(), 0, context);
  const saveAsPlaylist = () => {
    createPlaylist.mutate(
      { name: title, tracks },
      { onSuccess: (p) => toast(`Saved "${p.name}" to playlists`, { action: { label: 'View', onClick: () => void navigate(`/playlist/${p.id}`) } }) },
    );
  };

  const actions = (
    <div className="mt-2 flex flex-wrap items-center justify-center gap-2 lg:justify-start lg:gap-3">
      <Button variant="primary" size="lg" icon={nowPlaying ? 'pause' : 'play'} onClick={playAll}>
        {nowPlaying ? 'Pause' : 'Play'}
      </Button>
      <ShuffleToggle />
      <IconButton
        icon="plus"
        label="Save as playlist"
        variant="filled"
        className="size-12"
        onClick={saveAsPlaylist}
        disabled={createPlaylist.isPending}
      />
    </div>
  );

  return (
    <div className="pb-8">
      {desktop ? (
        <header
          className={COLLECTION_HEADER}
          style={{ background: `linear-gradient(to bottom, rgb(${tint ?? 'var(--accent-rgb)'} / 0.38), transparent)` }}
        >
          <MixCover title={title} tracks={tracks} photo={photo} color={color} priority shape="lg" className={COLLECTION_COVER} />
          <div className="min-w-0 flex-1">
            <p className="text-caption font-semibold uppercase text-fg-2">Mix</p>
            <h1 className={cn(COLLECTION_TITLE, 'mt-1 font-extrabold text-balance text-fg')}>{title}</h1>
            <p className="mt-1 text-body text-fg-2">{subtitle}</p>
            {updated && <p className="mt-0.5 text-caption text-fg-3">{updated}</p>}
            {actions}
          </div>
        </header>
      ) : (
        <div style={tint ? ({ '--accent-rgb': tint } as CSSProperties) : undefined}>
          <CollapsingHeader
            title={title}
            onBack={() => void navigate(-1)}
            artwork={<MixCover title={title} tracks={tracks} photo={photo} color={color} priority shape="lg" />}
          >
            <div className="flex flex-col items-center">
              <p className={cn('text-caption text-fg-2', updated ? 'mb-0.5' : 'mb-2')}>{subtitle}</p>
              {updated && <p className="mb-2 text-caption text-fg-3">{updated}</p>}
              {actions}
            </div>
          </CollapsingHeader>
        </div>
      )}
      <TrackList tracks={tracks} context={context} numbered className={LIST_PAD} columns={columns} />
    </div>
  );
}
