import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useLikes } from '../../api/queries';
import { extractColors, toBackdrop } from '../../player/color';
import type { Rgb } from '../../player/color';
import { playOrToggle, useIsPlayingNow } from '../../player/playSource';
import type { PlaybackContext } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { BRAND_TILE } from '../../brand/geometry';
import { LogoGlyph } from '../../ui/Logo';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { LikedArt, PlaylistArt } from '../library';
import { entityRoute } from './entity';
import type { HomeItem } from './feed';
import { ArtInitials, PlayButton } from './HomeCards';

// Hero tint per artwork URL, kept across reloads so a reopened home paints the panel colour at once.
const TINT_KEY = 'bootleg-home-tint';
const TINT_CAP = 40;
const NEUTRAL = '44 44 52';

function readTints(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(TINT_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveTint(url: string, rgb: string): void {
  const all = readTints();
  delete all[url];
  const next = Object.fromEntries([...Object.entries(all), [url, rgb]].slice(-TINT_CAP));
  try {
    localStorage.setItem(TINT_KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: the tint is recomputed next time.
  }
}

const join = (c: Rgb) => `${c[0]} ${c[1]} ${c[2]}`;

/** The artwork's deep dominant colour as "r g b": cached value first, then sampled from the image. */
function useArtTint(url: string | null | undefined): string {
  const [sampled, setSampled] = useState<{ url: string; rgb: string } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    void extractColors(url).then((c) => {
      if (!live) return;
      const rgb = c.key === 'default' ? NEUTRAL : join(toBackdrop(c.dominant));
      setSampled({ url, rgb });
      saveTint(url, rgb);
    });
    return () => {
      live = false;
    };
  }, [url]);
  if (!url) return NEUTRAL;
  if (sampled?.url === url) return sampled.rgb;
  return readTints()[url] ?? NEUTRAL;
}

const rtf = typeof Intl !== 'undefined' ? new Intl.RelativeTimeFormat('en', { numeric: 'auto' }) : null;

function ago(at: number, now = Date.now()): string {
  const min = Math.round((now - at) / 60_000);
  if (!rtf || min < 1) return 'just now';
  if (min < 60) return rtf.format(-min, 'minute');
  const h = Math.round(min / 60);
  if (h < 24) return rtf.format(-h, 'hour');
  return rtf.format(-Math.round(h / 24), 'day');
}

const KIND: Record<HomeItem['kind'], string> = {
  album: 'Album',
  mixtape: 'Mixtape',
  playlist: 'Playlist',
  ytplaylist: 'Playlist',
  artist: 'Artist',
};

interface ShellProps {
  tint: string;
  label: string;
  art: ReactNode;
  title: string;
  meta: ReactNode;
  to?: string;
  linkState?: unknown;
  action: ReactNode;
  className?: string;
}

/**
 * The panel: lit from the top-left by the cover's own colour (a local variable, never the global
 * accent), cover left, title and context right, one big action at the bottom of the text column.
 * Desktop: a size container (`hero`) that scales its title with its own width and stacks the cover
 * on top below 520px. Phones keep the fixed layout (a smaller cover and title under 375px wide, so a
 * three-line title fits the text column).
 */
function HeroShell({ tint, label, art, title, meta, to, linkState, action, className }: ShellProps) {
  const body = (
    <>
      <div className="w-[var(--hero-art)] shrink-0 self-start shadow-[0_18px_40px_-14px_rgb(0_0_0/0.75)]">{art}</div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-1 pb-16 lg:gap-2 lg:pt-2">
        <h2
          title={title}
          className="line-clamp-3 text-title font-extrabold max-[374px]:text-heading text-balance text-white lg:line-clamp-2 lg:text-[clamp(1.75rem,9cqi,4rem)] lg:leading-[1.05] lg:tracking-[-0.035em] lg:break-words"
        >
          {title}
        </h2>
        <div className="flex min-w-0 flex-col gap-0.5 text-caption text-white/72 lg:text-body">{meta}</div>
      </div>
    </>
  );
  return (
    <section
      aria-label={label}
      className={cn(
        'relative isolate flex overflow-hidden rounded-xl bg-surface [--hero-art:120px] max-[374px]:[--hero-art:96px] lg:@container/hero lg:[--hero-art:clamp(140px,30cqi,216px)]',
        className,
      )}
      style={{ '--hero-rgb': tint } as CSSProperties}
    >
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 transition-[background] duration-500"
        style={{
          background:
            'radial-gradient(120% 100% at 0% 0%, rgb(var(--hero-rgb) / 0.95), rgb(var(--hero-rgb) / 0.45) 55%, rgb(var(--hero-rgb) / 0.2) 100%)',
        }}
      />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-xl shadow-[inset_0_1px_0_rgb(255_255_255/0.1),inset_0_0_0_1px_rgb(255_255_255/0.06)]" />
      {to ? (
        <PressableLink to={to} state={linkState} pressScale={0.985} className="flex min-w-0 flex-1 gap-4 p-4 lg:gap-6 lg:p-6 @max-[520px]/hero:flex-col">
          {body}
        </PressableLink>
      ) : (
        <div className="flex min-w-0 flex-1 gap-4 p-4 lg:gap-6 lg:p-6 @max-[520px]/hero:flex-col">{body}</div>
      )}
      <div className="absolute bottom-4 left-[calc(var(--hero-art)+2rem)] lg:bottom-6 lg:left-[calc(var(--hero-art)+3rem)] @max-[520px]/hero:left-6">
        {action}
      </div>
    </section>
  );
}

function HeroArt({ item }: { item: HomeItem }) {
  if (item.playlist) return <PlaylistArt playlist={item.playlist} className="w-full" />;
  return (
    <Artwork
      src={item.artworkUrl}
      alt=""
      shape={item.kind === 'artist' ? 'full' : 'md'}
      priority
      className="w-full"
      fallback={<ArtInitials name={item.title} className="text-title" />}
    />
  );
}

/** Feature for the most relevant collection: big cover, its colour, and play-all. */
export function HomeHero({ item, className }: { item: HomeItem; className?: string }) {
  const tint = useArtTint(item.artworkUrl);
  const kind = item.playlist ? `Playlist · ${item.playlist.trackCount} ${item.playlist.trackCount === 1 ? 'song' : 'songs'}` : [KIND[item.kind], item.subtitle].filter(Boolean).join(' · ');
  const when = item.lastAt > 0 ? `${item.plays > 0 ? 'Played' : 'Opened'} ${ago(item.lastAt)}` : null;
  return (
    <HeroShell
      tint={tint}
      label="Jump back in"
      art={<HeroArt item={item} />}
      title={item.title}
      meta={
        <>
          <span className="truncate font-semibold text-white/85 lg:whitespace-normal">{kind}</span>
          {when && <span className="truncate lg:whitespace-normal">{when}</span>}
        </>
      }
      to={entityRoute(item)}
      linkState={{ art: item.artworkUrl, name: item.kind === 'artist' ? item.title : undefined }}
      action={<PlayButton item={item} label="Jump back in" shortLabel="Resume" className="shadow-[0_10px_24px_-10px_rgb(0_0_0/0.7)]" />}
      className={className}
    />
  );
}

const LIKED_CONTEXT: PlaybackContext = { kind: 'liked', label: 'Liked Songs', route: '/library/liked' };

/** No history yet, but likes: feature Liked Songs. */
export function LikedHero({ count, className }: { count: number; className?: string }) {
  const likes = useLikes();
  const nowPlaying = useIsPlayingNow(LIKED_CONTEXT);
  const play = () => {
    const tracks = likes.data;
    if (tracks?.length) playOrToggle(tracks.slice(), 0, LIKED_CONTEXT);
  };
  return (
    <HeroShell
      tint="82 44 150"
      label="Liked Songs"
      art={<LikedArt className="w-full rounded-md" iconSize={44} />}
      title="Liked Songs"
      meta={<span className="font-semibold text-white/85">{`${count} ${count === 1 ? 'song' : 'songs'}`}</span>}
      to="/library/liked"
      action={
        <Pressable
          onClick={play}
          disabled={!likes.data?.length}
          pressScale={0.92}
          className="fill-accent flex h-12 items-center gap-2 rounded-full pr-5 pl-4 text-body font-bold whitespace-nowrap"
        >
          <Icon name={nowPlaying ? 'pause' : 'play'} size={22} className={nowPlaying ? '' : 'translate-x-px'} />
          {nowPlaying ? 'Pause' : 'Play'}
        </Pressable>
      }
      className={className}
    />
  );
}

/** Empty account: the brand mark as the cover and one way in. */
export function WelcomeHero({ onSearch, className }: { onSearch: () => void; className?: string }) {
  return (
    <HeroShell
      tint="150 40 96"
      label="Welcome"
      art={
        <div className="flex aspect-square w-full items-center justify-center rounded-md text-[#fffbfc]" style={BRAND_TILE}>
          <LogoGlyph className="h-auto w-[72%]" />
        </div>
      }
      title="Let's find your sound"
      meta={<span>Search for an artist, an album or a mixtape. What you play shows up here.</span>}
      action={
        <Pressable onClick={onSearch} pressScale={0.94} className="fill-solid flex h-12 items-center gap-2 rounded-full pr-5 pl-4 text-body font-bold whitespace-nowrap">
          <Icon name="search" size={20} />
          Search
        </Pressable>
      }
      className={className}
    />
  );
}
