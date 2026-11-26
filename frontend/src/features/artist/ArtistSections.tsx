import { useState } from "react";
import type { ReactNode } from "react";
import type { Track, UnofficialRelease } from "../../api/types";
import type { PlaybackContext } from "../../player/store";
import { usePlayerStore } from "../../player/store";
import { usePrepareFirst } from "../../player/usePrepareFirst";
import { useNavigate } from "react-router";
import { IconButton } from "../../ui/IconButton";
import { Pressable } from "../../ui/Pressable";
import { Artwork } from "../../ui/Artwork";
import { PressableLink } from "../../ui/Pressable";
import { ReleaseShelf } from "../cards";
import { TrackRow } from "../tracks";

const TOP_SONGS_COLLAPSED = 5;

export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="flex min-h-11 items-end px-4 text-heading font-bold text-fg lg:px-8">
      {children}
    </h2>
  );
}

const viewsFormat = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function TopSongs({
  tracks,
  context,
  title = "Top songs",
  showViews = false,
}: {
  tracks: readonly Track[];
  context: PlaybackContext;
  title?: string;
  showViews?: boolean;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? tracks : tracks.slice(0, TOP_SONGS_COLLAPSED);
  usePrepareFirst(shown.map((t) => t.videoId));
  return (
    <section className="flex flex-col gap-1">
      <SectionTitle>{title}</SectionTitle>
      <ul className="px-1 lg:px-5">
        {shown.map((t, i) => (
          <li key={`${t.id}:${i}`}>
            <TrackRow
              track={t}
              plays={showViews ? undefined : t.views}
              onPlay={() =>
                usePlayerStore.getState().play(tracks.slice(), i, context)
              }
              trailing={
                showViews && t.views ? (
                  <span className="tabular shrink-0 text-caption text-fg-3">
                    {viewsFormat.format(t.views)} views
                  </span>
                ) : undefined
              }
            />
          </li>
        ))}
      </ul>
      {tracks.length > TOP_SONGS_COLLAPSED && (
        <Pressable
          onClick={() => setAll((v) => !v)}
          aria-expanded={all}
          className="mx-4 mt-1 min-h-11 self-start rounded-full text-caption font-semibold text-fg-2 hover:text-fg lg:mx-8"
        >
          {all
            ? "Show less"
            : `Show ${tracks.length - TOP_SONGS_COLLAPSED} more`}
        </Pressable>
      )}
    </section>
  );
}

function UnofficialCard({ release }: { release: UnofficialRelease }) {
  return (
    <PressableLink
      to={`/unofficial/${encodeURIComponent(release.id)}`}
      state={{ art: release.artworkUrl }}
      className="flex w-full min-w-0 flex-col gap-3 rounded-md text-left"
    >
      <Artwork
        src={release.artworkUrl}
        alt=""
        shape="md"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-body font-semibold text-fg">
          {release.title}
        </span>
        <span className="truncate text-caption text-fg-2">
          {release.year ? `Mixtape · ${release.year}` : "Mixtape"}
        </span>
      </div>
    </PressableLink>
  );
}

export function UnofficialShelf({
  releases,
  storageKey,
}: {
  releases: readonly UnofficialRelease[];
  storageKey: string;
}) {
  return (
    <ReleaseShelf
      title="Unofficial releases"
      storageKey={storageKey}
      items={releases}
      renderItem={(r) => <UnofficialCard key={r.id} release={r} />}
    />
  );
}

export function FromYouTube({
  tracks,
  artistName,
  route,
}: {
  tracks: readonly Track[];
  artistName: string;
  route: string;
}) {
  const navigate = useNavigate();
  const context: PlaybackContext = {
    kind: "artist",
    label: `${artistName} on YouTube`,
    route,
  };
  return (
    <section className="flex flex-col gap-1">
      <SectionTitle>From YouTube</SectionTitle>
      <p className="px-4 pb-1 text-caption text-fg-3 lg:px-8">
        Live sets, mixes and other uploads.
      </p>
      <ul className="px-1 lg:px-5">
        {tracks.map((t, i) => (
          <li key={`${t.id}:${i}`} className="flex items-center">
            {/* The row's swipe wrapper sizes itself, so the flex share goes on a wrapper of its own. */}
            <div className="min-w-0 flex-1">
              <TrackRow
                track={t}
                onPlay={() =>
                  usePlayerStore.getState().play(tracks.slice(), i, context)
                }
              />
            </div>
            {t.labels.includes("mixtape") && (
              <IconButton
                icon="library"
                label={`Open ${t.title} as mixtape`}
                variant="filled"
                iconSize={18}
                className="mr-2 shrink-0"
                onClick={() => void navigate(`/mixtape/${t.parentVideoId ?? t.videoId}`)}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function About({ text, name }: { text: string; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="flex flex-col gap-1 px-4 lg:px-8">
      <h2 className="flex min-h-11 items-end text-heading font-bold text-fg">
        About {name}
      </h2>
      <p
        className={`max-w-prose whitespace-pre-line text-body text-fg-2 ${open ? "" : "line-clamp-4"}`}
      >
        {text}
      </p>
      <Pressable
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="min-h-11 self-start rounded-full pr-3 text-caption font-semibold text-fg hover:underline"
      >
        {open ? "Show less" : "Read more"}
      </Pressable>
    </section>
  );
}
