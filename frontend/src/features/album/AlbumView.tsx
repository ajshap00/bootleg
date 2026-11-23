import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { AlbumPage, Label } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { ExplicitBadge } from '../../ui/ExplicitBadge';
import { Button } from '../../ui/Button';
import { CollapsingHeader } from '../../ui/CollapsingHeader';
import { IconButton } from '../../ui/IconButton';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { TrackList } from '../tracks';
import { SortButton } from '../sort/SortButton';
import { sortItems, useSort } from '../sort/sort';
import type { SortKey } from '../sort/sort';
import { DownloadButton } from '../downloads';
import type { CollectionInput } from '../downloads';
import { formatTotalDuration, pluralSongs } from './format';
import { MoreSheet } from './MoreSheet';
import { useArtworkTint } from './useArtworkTint';

const KIND_LABEL: Record<AlbumPage['kind'], string> = {
  album: 'Album',
  single: 'Single',
  ep: 'EP',
  playlist: 'Playlist',
  mixtape: 'Mixtape',
};

const PLAYLIST_SORT_KEYS: readonly SortKey[] = ['title', 'artist', 'album', 'duration'];

const OFFICIAL_ONLY: readonly Label[] = ['official'];

export interface AlbumViewProps {
  page: AlbumPage;
  /** Route of this page, stored in the playback context. */
  route: string;
  onSave?: () => void;
  saved?: boolean;
}

export function AlbumView({ page, route, onSave, saved }: AlbumViewProps) {
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const [more, setMore] = useState(false);
  const [descOpen, setDescOpen] = useState(false);
  const tint = useArtworkTint(page.artworkUrl);
  const sortable = page.kind === 'playlist';
  const [sort, setSort] = useSort(`yt:${page.browseId}`);
  const tracks = useMemo(
    () => (sortable ? sortItems(page.tracks, sort, (t) => t) : page.tracks),
    [sortable, page.tracks, sort],
  );
  const numbered = page.kind === 'album' || page.kind === 'single' || page.kind === 'ep';
  const context: PlaybackContext = {
    kind: numbered ? 'album' : 'playlist',
    label: page.title,
    route,
  };

  const subtitle = [KIND_LABEL[page.kind], page.year, pluralSongs(page.trackCount || page.tracks.length), page.duration > 0 ? formatTotalDuration(page.duration) : null]
    .filter(Boolean)
    .join(' · ');

  const playAll = () => usePlayerStore.getState().play(tracks.slice(), 0, context);
  const shuffleAll = () => {
    const s = usePlayerStore.getState();
    s.setShuffle(true);
    s.play(tracks.slice(), Math.floor(Math.random() * tracks.length), context);
  };
  const empty = page.tracks.length === 0;
  const download = (): CollectionInput => {
    const [, kind = 'album', id = page.browseId] = route.split('/');
    return {
      kind: kind === 'ytplaylist' ? 'ytplaylist' : 'album',
      id,
      title: page.title,
      subtitle: page.artist,
      artworkUrl: page.artworkUrl,
      route,
      apiPath: `/api/${kind}/${encodeURIComponent(id)}`,
      tracks: page.tracks,
    };
  };

  const artist = page.artistId ? (
    <Link to={`/artist/${page.artistId}`} className="inline-flex min-h-11 items-center font-semibold text-fg hover:underline">
      {page.artist}
    </Link>
  ) : (
    <span className="inline-flex min-h-11 items-center font-semibold text-fg">{page.artist}</span>
  );

  const actions = (
    <div className="mt-2 flex items-center justify-center gap-3 lg:justify-start">
      <Button variant="primary" size="lg" icon="play" onClick={playAll} disabled={empty}>
        Play
      </Button>
      <IconButton icon="shuffle" label="Shuffle" variant="filled" className="size-12" onClick={shuffleAll} disabled={empty} />
      {onSave && (
        <IconButton
          icon={saved ? 'check' : 'plus'}
          label={saved ? 'Saved' : 'Save to library'}
          variant="filled"
          className="size-12"
          active={saved}
          onClick={onSave}
        />
      )}
      <DownloadButton collection={download} disabled={empty} />
      <IconButton icon="more" label="More" variant="filled" className="size-12" onClick={() => setMore(true)} />
    </div>
  );

  // Releases only: one explicit song should not badge a whole YouTube playlist.
  const explicit = page.kind !== 'playlist' && page.tracks.some((t) => t.explicit === true);
  const tintStyle = tint ? ({ '--accent-rgb': tint } as React.CSSProperties) : undefined;

  return (
    <div>
      {desktop ? (
        <header
          className="flex items-end gap-8 px-8 pt-12 pb-8"
          style={{ background: `linear-gradient(to bottom, rgb(${tint ?? 'var(--accent-rgb)'} / 0.38), transparent)` }}
        >
          <Artwork src={page.artworkUrl} alt="" shape="lg" priority className="w-56 shadow-[0_24px_60px_rgb(0_0_0/0.5)] xl:w-64" />
          <div className="min-w-0 flex-1">
            <p className="text-caption font-semibold uppercase text-fg-2">{KIND_LABEL[page.kind]}</p>
            <h1 className="mt-1 text-display font-extrabold text-balance text-fg">
              {page.title}
              {explicit && <ExplicitBadge explicit size="md" className="ml-3 align-middle" />}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-body text-fg-2">
              {artist}
              <span aria-hidden="true">·</span>
              <span>{subtitle.split(' · ').slice(1).join(' · ')}</span>
            </p>
            {actions}
          </div>
        </header>
      ) : (
        <div style={tintStyle}>
          <CollapsingHeader
            title={page.title}
            subtitle={undefined}
            titleBadge={explicit ? <ExplicitBadge explicit size="md" /> : undefined}
            onBack={() => void navigate(-1)}
            artwork={<Artwork src={page.artworkUrl} alt="" shape="lg" priority />}
          >
            <div className="flex flex-col items-center">
              <div>{artist}</div>
              <p className="text-caption text-fg-2">{subtitle}</p>
              {actions}
            </div>
          </CollapsingHeader>
        </div>
      )}

      {page.description && (
        <div className="w-full max-w-[70ch] px-4 pt-1 pb-4 lg:px-8">
          <p className={`text-caption leading-relaxed text-fg-2 ${descOpen ? '' : 'line-clamp-3'}`}>{page.description}</p>
          <button
            type="button"
            aria-expanded={descOpen}
            onClick={() => setDescOpen((v) => !v)}
            className="mt-1 inline-flex min-h-11 items-center text-caption font-semibold text-fg"
          >
            {descOpen ? 'Less' : 'More'}
          </button>
        </div>
      )}

      {/* Mounted after the header so the shared-element morph is not blocked by the rows. */}
      {sortable && !empty && (
        <div className="flex justify-end px-3 lg:px-7">
          <SortButton sort={sort} onChange={setSort} keys={PLAYLIST_SORT_KEYS} />
        </div>
      )}
        <TrackList
          tracks={tracks}
          context={context}
          numbered={numbered}
          hideLabels={numbered ? OFFICIAL_ONLY : undefined}
          className="px-1 lg:px-5"
        />
      <MoreSheet page={page} open={more} onClose={() => setMore(false)} />
    </div>
  );
}
