import { motion, useScroll, useTransform } from "motion/react";
import { useNavigate } from "react-router";
import type { ArtistPage as ArtistData } from "../../api/types";
import { useToggleSaveArtist } from "../../api/mutations";
import { useIsArtistSaved } from "../../api/queries";
import { useIsReducedMotion } from "../../design/motion";
import { pageScrollRef } from "../../layout/pageScroll";
import { Artwork } from "../../ui/Artwork";
import { useIsPlayingNow } from "../../player/playSource";
import type { PlaybackContext } from "../../player/store";
import { Button } from "../../ui/Button";
import { ShuffleToggle } from "../../player/ShuffleToggle";
import { IconButton } from "../../ui/IconButton";

const PARALLAX_RANGE = 420;

/** Full-bleed header. Image translates and scales with scroll; only transform and opacity animate. */
export function ArtistHero({
  artist,
  context,
  onPlay,
}: {
  artist: ArtistData;
  context: PlaybackContext;
  onPlay: () => void;
}) {
  const navigate = useNavigate();
  const nowPlaying = useIsPlayingNow(context);
  const reduce = useIsReducedMotion();
  const { scrollY } = useScroll({ container: pageScrollRef });
  const y = useTransform(
    scrollY,
    [0, PARALLAX_RANGE],
    [0, reduce ? 0 : PARALLAX_RANGE * 0.4],
  );
  const scale = useTransform(scrollY, [-200, 0], [reduce ? 1 : 1.25, 1], {
    clamp: true,
  });
  const textOpacity = useTransform(
    scrollY,
    [PARALLAX_RANGE * 0.3, PARALLAX_RANGE * 0.7],
    [1, 0],
  );
  const empty = artist.topSongs.length === 0;
  const { toggle } = useToggleSaveArtist();
  const following = useIsArtistSaved(artist.browseId);

  return (
    // data-hero: full-bleed under the desktop back bar (AppShell skips the bar's top offset for it).
    <header data-hero="" className="relative h-[min(44vh,420px)] min-h-72 overflow-hidden">
      <motion.div className="absolute inset-0 origin-top" style={{ y, scale }}>
        <Artwork
          src={artist.headerUrl ?? artist.artworkUrl}
          alt=""
          shape="none"
          priority
          className="size-full"
          style={{ aspectRatio: "auto", width: "100%", height: "100%" }}
        />
      </motion.div>
      <div
        aria-hidden="true"
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(to bottom, rgb(0 0 0 / 0.25) 0%, transparent 35%, var(--bg) 100%)",
        }}
      />
      <div className="absolute top-[calc(var(--safe-top)+8px)] left-2 z-10 lg:hidden">
        <IconButton
          icon="chevron-left"
          label="Back"
          variant="filled"
          className="bg-black/35"
          onClick={() => void navigate(-1)}
        />
      </div>
      <div className="absolute inset-x-0 bottom-0 px-4 pb-5 lg:px-8">
        <Artwork
          src={artist.artworkUrl}
          alt=""
          shape="full"
          priority
          className="mb-3 size-24 lg:size-40"
        />
        <motion.div style={{ opacity: textOpacity }}>
          <h1 className="text-display font-extrabold text-balance text-fg lg:text-[48px] lg:leading-[52px]">
            {artist.name}
          </h1>
          {artist.subscribers && (
            <p className="mt-1 text-body text-fg-2">
              {artist.subscribers} subscribers
            </p>
          )}
          <div className="mt-4 flex items-center gap-3">
            <Button
              variant="primary"
              size="lg"
              icon={nowPlaying ? "pause" : "play"}
              className="min-[360px]:min-w-38"
              onClick={onPlay}
              disabled={empty}
            >
              {nowPlaying ? "Pause" : "Play"}
            </Button>
            <ShuffleToggle disabled={empty} className="bg-black/35" />
            <IconButton
              icon={following ? "check" : "plus"}
              label={following ? "Following" : "Follow"}
              variant="filled"
              className="size-12 bg-black/35"
              active={following}
              onClick={() =>
                toggle({
                  browseId: artist.browseId,
                  name: artist.name,
                  artworkUrl: artist.artworkUrl,
                  subscribers: artist.subscribers,
                })
              }
            />
          </div>
        </motion.div>
      </div>
    </header>
  );
}
