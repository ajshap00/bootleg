import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchArtist } from '../../api/queries';
import type { AlbumPage, Label } from '../../api/types';
import { playOrToggle, useIsPlayingNow } from '../../player/playSource';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { ExplicitBadge } from '../../ui/ExplicitBadge';
import { Button } from '../../ui/Button';
import { ShuffleToggle } from '../../player/ShuffleToggle';
import { CollapsingHeader } from '../../ui/CollapsingHeader';
import { IconButton } from '../../ui/IconButton';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { cn } from '../../ui/cn';
import { COLLECTION_COVER, COLLECTION_HEADER, COLLECTION_TITLE, LIST_PAD, TOOLBAR_PAD } from '../../ui/collectionLayout';
import { TrackList, useTrackColumns } from '../tracks';
import { SortButton } from '../sort/SortButton';
import { sortItems, useSort } from '../sort/sort';
import type { SortKey } from '../sort/sort';
import { DownloadScope, useCollectionDownload } from '../downloads';
import { CollectionDownloadedMark } from '../downloads/DownloadedMark';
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
  const qc = useQueryClient();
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
  // A release's rows all share its album, so only YouTube playlists get the Album column.
  const columns = useTrackColumns(!numbered);
  const context: PlaybackContext = {
    kind: numbered ? 'album' : 'playlist',
    label: page.title,
    route,
  };

  const subtitle = [KIND_LABEL[page.kind], page.year, pluralSongs(page.trackCount || page.tracks.length), page.duration > 0 ? formatTotalDuration(page.duration) : null]
    .filter(Boolean)
    .join(' · ');

  const nowPlaying = useIsPlayingNow(context);
  const playAll = () => playOrToggle(tracks.slice(), 0, context);
  const empty = page.tracks.length === 0;
  const collection = (): CollectionInput => {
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
  const download = useCollectionDownload(collection, { disabled: empty });
  const mark = <CollectionDownloadedMark downloadKey={download.key} check />;

  const artistId = page.artistId;
  const artist = artistId ? (
    <Link
      to={`/artist/${artistId}`}
      onPointerEnter={() => void prefetchArtist(qc, artistId)}
      onPointerDown={() => void prefetchArtist(qc, artistId, { intent: true })}
      className="inline-flex min-h-11 items-center font-semibold text-fg hover:underline"
    >
      {page.artist}
    </Link>
  ) : (
    <span className="inline-flex min-h-11 items-center font-semibold text-fg">{page.artist}</span>
  );

  const actions = (
    <div className="mt-2 flex items-center justify-center gap-3 lg:flex-wrap lg:justify-start">
      <Button variant="primary" size="lg" icon={nowPlaying ? 'pause' : 'play'} className="min-[360px]:min-w-38" onClick={playAll} disabled={empty}>
        {nowPlaying ? 'Pause' : 'Play'}
      </Button>
      <ShuffleToggle disabled={empty} />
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
      <IconButton icon="more" label="More album actions" variant="filled" className="size-12" onClick={() => setMore(true)} />
    </div>
  );

  // Releases only: one explicit song should not badge a whole YouTube playlist.
  const explicit = page.kind !== 'playlist' && page.tracks.some((t) => t.explicit === true);
  const tintStyle = tint ? ({ '--accent-rgb': tint } as React.CSSProperties) : undefined;

  return (
    <DownloadScope value={download.key}>
    <div>
      {desktop ? (
        <header
          className={COLLECTION_HEADER}
          style={{ background: `linear-gradient(to bottom, rgb(${tint ?? 'var(--accent-rgb)'} / 0.38), transparent)` }}
        >
          <Artwork src={page.artworkUrl} alt="" shape="lg" priority className={COLLECTION_COVER} />
          <div className="min-w-0 flex-1">
            <p className="text-caption font-semibold uppercase text-fg-2">{KIND_LABEL[page.kind]}</p>
            <h1 className={cn(COLLECTION_TITLE, 'mt-1 font-extrabold text-balance text-fg')}>
              {page.title}
              {explicit && <ExplicitBadge explicit size="md" className="ml-3 align-middle" />}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-body text-fg-2">
              {artist}
              <span aria-hidden="true">·</span>
              {mark}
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
              <p className="flex items-center gap-1.5 text-caption text-fg-2">
                {mark}
                {subtitle}
              </p>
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
            aria-label={descOpen ? 'Show less of the description' : 'Show full description'}
            onClick={() => setDescOpen((v) => !v)}
            className="mt-1 inline-flex min-h-11 items-center text-caption font-semibold text-fg"
          >
            {descOpen ? 'Less' : 'More'}
          </button>
        </div>
      )}

      {/* Mounted after the header so the shared-element morph is not blocked by the rows. */}
      {sortable && !empty && (
        <div className={cn('flex justify-end', TOOLBAR_PAD)}>
          <SortButton sort={sort} onChange={setSort} keys={PLAYLIST_SORT_KEYS} />
        </div>
      )}
      <TrackList
        tracks={tracks}
        context={context}
        numbered={numbered}
        hideLabels={numbered ? OFFICIAL_ONLY : undefined}
        className={LIST_PAD}
        columns={columns}
      />
      <MoreSheet page={page} open={more} onClose={() => setMore(false)} extra={download.items} />
      {download.sheet}
    </div>
    </DownloadScope>
  );
}
