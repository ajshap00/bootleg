import { cn } from '../ui/cn';
import { Artwork } from '../ui/Artwork';
import { TrackMenu } from '../features/tracks/TrackMenu';
import { Icon } from '../ui/Icons';
import { Pressable } from '../ui/Pressable';
import { LikeButton } from '../features/tracks/LikeButton';
import { useUiStore } from '../layout/uiStore';
import { NextButton, PlayPauseButton, PlayerToggle, PrevButton, RepeatButton, ShuffleButton } from './Controls';
import { useNowPlayingUi } from './nowPlayingStore';
import { Elapsed, Remaining, Scrubber } from './Scrubber';
import { SleepIndicator } from './SleepTimerControls';
import { TrackArtistLink, TrackTitleLink } from './TrackLinks';
import { VolumeControl } from './VolumeControl';
import { useDisplayContext, useDisplayTrack } from './connect';
import { usePlaylist } from '../api/queries';
import { useRemoveFromPlaylist } from '../api/mutations';
import { ConnectStatus, DevicesButton } from './ConnectUi';

/** Desktop bottom bar: track info, transport, scrubber, volume, panel toggles. */
export function PlayerBar() {
  const track = useDisplayTrack();
  // Playing from one of your playlists: the song menu offers "Remove from This Playlist".
  const context = useDisplayContext();
  const playlistId = context?.route?.match(/^\/playlist\/(\d+)$/)?.[1];
  const playlist = usePlaylist(playlistId ? Number(playlistId) : undefined);
  const removeEntry = useRemoveFromPlaylist();
  const entry = track && playlist.data?.entries.find((e) => e.track.id === track.id);
  const onRemoveFromPlaylist =
    entry && entry.entryId > 0 && playlistId ? () => removeEntry.mutate(Number(playlistId), entry.entryId) : undefined;
  const panel = useUiStore((s) => s.rightPanel);
  const toggle = useUiStore((s) => s.toggleRightPanel);

  return (
    <div className="grid h-full grid-cols-[minmax(0,1fr)_minmax(360px,640px)_minmax(0,1fr)] items-center gap-4 px-4">
      <div className="flex min-w-0 items-center gap-3">
        {track ? (
          <>
            {/* Right-click the artwork or title for the song menu (add to playlist, queue, share...). */}
            <TrackMenu track={track} className="min-w-0" onRemoveFromPlaylist={onRemoveFromPlaylist}>
              <div className="flex min-w-0 items-center gap-3">
                <Pressable
                  aria-label="Open Now Playing"
                  pressScale={0.97}
                  onClick={() => useNowPlayingUi.getState().setOpen(true)}
                  className="shrink-0"
                >
                  <Artwork src={track.artworkUrl} shape="sm" size={56} priority />
                </Pressable>
                <div className="flex min-w-0 flex-col items-start">
                  <TrackTitleLink track={track} closeOverlay className="text-body font-semibold text-fg" />
                  <TrackArtistLink track={track} closeOverlay className="text-caption text-fg-2" />
                  <ConnectStatus className="mt-0.5" />
                </div>
              </div>
            </TrackMenu>
            <LikeButton track={track} size={20} />
          </>
        ) : (
          <>
            <div aria-hidden="true" className="flex size-14 shrink-0 items-center justify-center rounded-sm bg-surface-high text-fg-3">
              <Icon name="disc" size={24} />
            </div>
            <span className="truncate text-body text-fg-3">Nothing playing</span>
          </>
        )}
      </div>

      <div className="flex flex-col items-center">
        <div className={cn('flex items-center gap-2 transition-opacity duration-150', !track && 'opacity-40')}>
          <ShuffleButton iconSize={20} />
          <PrevButton iconSize={22} />
          <PlayPauseButton size="md" />
          <NextButton iconSize={22} />
          <RepeatButton iconSize={20} />
        </div>
        <div className="-mt-1 flex w-full items-center gap-2 text-caption text-fg-2">
          <Elapsed className="w-10 text-right" />
          <Scrubber />
          <Remaining className="w-10" />
        </div>
      </div>

      <div className="flex items-center justify-end gap-1">
        <SleepIndicator className="mr-1" />
        <PlayerToggle icon="lyrics" label="Lyrics" active={panel === 'lyrics'} iconSize={20} onClick={() => toggle('lyrics')} />
        <PlayerToggle icon="queue" label="Queue" active={panel === 'queue'} iconSize={20} onClick={() => toggle('queue')} />
        <DevicesButton iconSize={20} />
        <VolumeControl idle={!track} className={!track ? 'opacity-60' : undefined} />
      </div>
    </div>
  );
}
