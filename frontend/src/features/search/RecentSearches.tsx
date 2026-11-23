import { Link } from 'react-router';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { SwipeRow } from '../../ui/SwipeRow';
import { useRecentSearches } from './recentStore';

/** Recent queries: tap to re-run, swipe or tap x to remove, clear all. */
export function RecentSearches({ onPick }: { onPick: (q: string) => void }) {
  const items = useRecentSearches((s) => s.items);
  const artists = useRecentSearches((s) => s.artists);
  const remove = useRecentSearches((s) => s.remove);
  const clear = useRecentSearches((s) => s.clear);
  if (items.length === 0) return null;

  return (
    <section aria-label="Recent searches">
      <div className="flex min-h-11 items-center justify-between pb-1">
        <h2 className="text-heading font-bold text-fg">Recent searches</h2>
        <Pressable onClick={clear} className="tap -mr-2 rounded-sm px-2 text-caption font-semibold text-fg-2 hover:text-fg">
          Clear all
        </Pressable>
      </div>
      <ul className="-mx-4">
        {items.map((q) => (
          <li key={q}>
            <SwipeRow actionLabel="Remove" actionIcon="close" direction="left" tone="danger" onCommit={() => remove(q)}>
              <div className="flex items-center">
                {artists[q.toLowerCase()] ? (
                  <Link
                    to={`/artist/${artists[q.toLowerCase()]!.browseId}`}
                    className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-4 text-left transition-colors hover:bg-white/5 lg:rounded-sm"
                  >
                    <Artwork src={artists[q.toLowerCase()]!.artworkUrl} shape="full" size={40} className="size-10 shrink-0" />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-body font-semibold text-fg">{artists[q.toLowerCase()]!.name}</span>
                      <span className="truncate text-caption text-fg-2">Artist</span>
                    </span>
                  </Link>
                ) : (
                  <Pressable
                    pressScale={0.985}
                    onClick={() => onPick(q)}
                    className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-4 text-left transition-colors hover:bg-white/5 lg:rounded-sm"
                  >
                    <Icon name="clock" size={18} className="shrink-0 text-fg-3" />
                    <span className="truncate text-body text-fg">{q}</span>
                  </Pressable>
                )}
                <Pressable
                  aria-label={`Remove ${q}`}
                  onClick={() => remove(q)}
                  className="tap flex shrink-0 items-center justify-center text-fg-3 hover:text-fg"
                >
                  <Icon name="close" size={18} />
                </Pressable>
              </div>
            </SwipeRow>
          </li>
        ))}
      </ul>
    </section>
  );
}
