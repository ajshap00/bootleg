import { useShares } from '../../api/queries';
import type { Share } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { PlaylistArt } from '../library/PlaylistArt';

const RECENT_MS = 7 * 24 * 3600 * 1000;
const MAX = 6;

function isRecent(s: Share): boolean {
  return Date.now() - new Date(s.createdAt).getTime() < RECENT_MS;
}

/** Home teaser: shows only when something is unseen or arrived this week. */
export function SharedShelf() {
  const { data } = useShares();
  const shown = (data ?? []).filter((s) => !s.seen || isRecent(s)).slice(0, MAX);
  if (shown.length === 0) return null;
  const unseen = shown.filter((s) => !s.seen).length;

  return (
    <section className="flex flex-col gap-2" aria-label="Shared with you">
      <div className="flex items-center justify-between px-4">
        <h2 className="flex items-center gap-2 text-heading font-bold text-fg">
          Shared with you
          {unseen > 0 && (
            <span className="rounded-full bg-accent px-2 py-0.5 text-micro font-bold text-on-accent tabular">{unseen}</span>
          )}
        </h2>
        <PressableLink to="/shares" className="inline-flex min-h-11 items-center text-caption font-semibold text-fg-2">
          Open inbox
        </PressableLink>
      </div>
      <ul className="flex flex-col px-2">
        {shown.map((s) => {
          const body = (
            <>
              <span className="relative shrink-0">
                {s.track ? (
                  <Artwork src={s.track.artworkUrl} shape="sm" size={48} />
                ) : s.playlist ? (
                  <PlaylistArt playlist={s.playlist} className="size-12 rounded-sm" />
                ) : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-semibold text-fg">{s.track?.title ?? s.playlist?.name}</span>
                <span className="block truncate text-caption text-fg-2">
                  {s.from.username} shared {s.track ? 'a song' : 'a playlist'}
                </span>
              </span>
              {!s.seen && <span className="size-2 shrink-0 rounded-full bg-accent" aria-label="New" />}
            </>
          );
          const cls = 'flex min-h-14 w-full items-center gap-3 rounded-sm px-2 py-1 text-left transition-colors hover:bg-white/5';
          return (
            <li key={s.id}>
              {s.track ? (
                <Pressable
                  pressScale={0.985}
                  className={cls}
                  onClick={() => usePlayerStore.getState().play([s.track!], 0, { kind: 'other', label: `Shared by ${s.from.username}`, route: '/shares' })}
                >
                  {body}
                </Pressable>
              ) : (
                <PressableLink to="/shares" pressScale={0.985} className={cls}>
                  {body}
                </PressableLink>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
