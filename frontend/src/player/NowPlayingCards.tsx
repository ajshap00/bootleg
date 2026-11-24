import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Link } from 'react-router';
import { useArtistForCard, useCredits, useLyrics } from '../api/queries';
import type { Credit, LyricLine, Track } from '../api/types';
import { lyricsParams } from '../features/lyrics/params';
import { useActiveLine, useLyricsDelay } from '../features/lyrics/sync';
import { Artwork } from '../ui/Artwork';
import { cn } from '../ui/cn';
import { Pressable } from '../ui/Pressable';
import { useNowPlayingUi } from './nowPlayingStore';

const PREVIEW_LINES = 5;
const CREDITS_PER_GROUP = 3;

export interface NowPlayingCardsProps {
  track: Track;
  /** Opens the full lyrics (the overlay's lyrics view, or the desktop panel's). */
  onOpenLyrics: () => void;
  /** Inside the full-screen overlay: links close it on the way out. */
  inOverlay?: boolean;
  className?: string;
}

/**
 * The cards under Now Playing: lyrics preview, about the artist, credits. Each hides itself when
 * it has nothing to show. The artist and credits load only once the cards come near the screen.
 */
export function NowPlayingCards({ track, onOpenLyrics, inOverlay = false, className }: NowPlayingCardsProps) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useNearScreen(ref, track.id);
  return (
    <div ref={ref} className={cn('flex min-h-px flex-col gap-3', className)}>
      <LyricsCard track={track} onOpen={onOpenLyrics} />
      <ArtistCard key={`a-${track.id}`} track={track} enabled={near} inOverlay={inOverlay} />
      <CreditsCard key={`c-${track.id}`} track={track} enabled={near} />
    </div>
  );
}

/** True once `ref` has come within a screen of the viewport (inside any scroller); resets per `key`. */
function useNearScreen(ref: RefObject<Element | null>, key: string): boolean {
  const [nearKey, setNearKey] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          setNearKey(key);
        }
      },
      { rootMargin: '100% 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, key]);
  return nearKey === key || typeof IntersectionObserver === 'undefined';
}

function Card({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="fill-glass overflow-hidden rounded-md">
      <h3 id={id} className="px-4 pt-4 text-sub font-bold text-fg">
        {title}
      </h3>
      {children}
      {footer}
    </section>
  );
}

// ---- lyrics preview ----

function LyricsCard({ track, onOpen }: { track: Track; onOpen: () => void }) {
  const params = lyricsParams(track);
  const q = useLyrics(params);
  // Placeholder data is the previous song's lyrics: never preview those under this song.
  if (!params || q.isPlaceholderData || !q.data) return null;
  const { synced, plain } = q.data;
  let body: ReactNode;
  if (synced && synced.length > 0) body = <SyncedPreview key={params.videoId} trackKey={params.videoId} lines={synced} />;
  else if (plain?.trim()) body = <PlainPreview text={plain} />;
  else return null;
  return (
    <Card title="Lyrics">
      <Pressable
        pressScale={0.98}
        onClick={onOpen}
        className="block w-full px-4 pt-2 pb-4 text-left"
      >
        {body}
        <span className="mt-3 block text-caption font-semibold text-fg-2">Show lyrics</span>
      </Pressable>
    </Card>
  );
}

/** The line being sung and the next few, following playback (same timing as the full view). */
function SyncedPreview({ trackKey, lines }: { trackKey: string; lines: LyricLine[] }) {
  const [delay] = useLyricsDelay(trackKey);
  const active = useActiveLine(lines, delay);
  // Blank and "♪" (instrumental) lines are skipped; before the first line, preview from the top.
  const texts = lines.map((l) => (/[\p{L}\p{N}]/u.test(l.text) ? l.text.trim() : ''));
  const shown: { i: number; text: string }[] = [];
  for (let i = Math.max(0, active); i < lines.length && shown.length < PREVIEW_LINES; i++) {
    if (texts[i]) shown.push({ i, text: texts[i] ?? '' });
  }
  return (
    <span className="block" aria-live="off">
      {shown.map(({ i, text }) => (
        <span
          key={i}
          className={cn(
            'block line-clamp-2 text-sub font-bold transition-opacity duration-150 motion-reduce:transition-none',
            i === active ? 'text-fg' : 'text-fg/45',
          )}
        >
          {text}
        </span>
      ))}
    </span>
  );
}

function PlainPreview({ text }: { text: string }) {
  const shown = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\[.*\]$/.test(l)) // "[Chorus]" section tags
    .slice(0, PREVIEW_LINES);
  return (
    <span className="block">
      {shown.map((l, i) => (
        <span key={i} className="block line-clamp-2 text-sub font-bold text-fg">
          {l}
        </span>
      ))}
    </span>
  );
}

// ---- about the artist ----

function ArtistCard({ track, enabled, inOverlay }: { track: Track; enabled: boolean; inOverlay: boolean }) {
  const q = useArtistForCard(track.artistId, enabled);
  const [expanded, setExpanded] = useState(false);
  const artist = q.data;
  if (!track.artistId || !artist) return null;
  const photo = artist.headerUrl ?? artist.artworkUrl;
  const bio = artist.description?.trim();
  const to = `/artist/${track.artistId}`;
  const close = () => {
    if (inOverlay) useNowPlayingUi.getState().setOpen(false);
  };
  return (
    <Card title="About the artist">
      <div className="px-4 pt-3 pb-4">
        <Link
          to={to}
          onClick={close}
          aria-label={`Go to artist ${artist.name}`}
          draggable={false}
          className="group block"
        >
          {photo && <Artwork src={photo} shape="sm" aspect={16 / 9} className="w-full" />}
          <span className={cn('block truncate text-heading font-bold text-fg group-hover:underline', photo && 'mt-3')}>
            {artist.name}
          </span>
          {artist.subscribers && <span className="block text-caption text-fg-2">{artist.subscribers} subscribers</span>}
        </Link>
        {bio && (
          <>
            <p className={cn('mt-2 whitespace-pre-line text-body text-fg-2', !expanded && 'line-clamp-4')}>{bio}</p>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="-ml-1 mt-1 min-h-11 rounded-full px-1 text-caption font-semibold text-fg hover:underline"
            >
              {expanded ? 'Less' : 'More'}
            </button>
          </>
        )}
      </div>
    </Card>
  );
}

// ---- credits ----

function CreditsCard({ track, enabled }: { track: Track; enabled: boolean }) {
  const q = useCredits(track, enabled);
  const [all, setAll] = useState(false);
  const c = q.data;
  if (!c) return null;
  const groups: [string, Credit[]][] = (
    [
      ['Performers', c.performers],
      ['Writers', c.writers],
      ['Producers', c.producers],
    ] as [string, Credit[]][]
  ).filter(([, people]) => people.length > 0);
  if (groups.length === 0) return null;
  const more = groups.some(([, people]) => people.length > CREDITS_PER_GROUP);
  return (
    <Card
      title="Credits"
      footer={
        <div className="flex items-center justify-between gap-2 px-4 pb-2">
          <p className="text-caption text-fg-3">Credits from Genius</p>
          {more && (
            <button
              type="button"
              onClick={() => setAll((v) => !v)}
              aria-expanded={all}
              className="min-h-11 rounded-full px-1 text-caption font-semibold text-fg hover:underline"
            >
              {all ? 'Show less' : 'Show all'}
            </button>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-3 px-4 pt-3 pb-2">
        {groups.map(([label, people]) => (
          <div key={label}>
            <h4 className="text-micro font-semibold tracking-wide text-fg-2 uppercase">{label}</h4>
            <ul className="mt-1">
              {(all ? people : people.slice(0, CREDITS_PER_GROUP)).map((p) => (
                <li key={p.name} className="py-1">
                  <span className="block truncate text-body font-semibold text-fg">{p.name}</span>
                  {label === 'Performers' && (
                    <span className="block truncate text-caption text-fg-2">{p.roles.join(', ')}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}
