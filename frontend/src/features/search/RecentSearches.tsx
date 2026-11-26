import { Link } from 'react-router';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { SwipeRow } from '../../ui/SwipeRow';
import { useRecentSearches } from './recentStore';
import type { RecentEntity } from './recentStore';
import { usePlayerStore } from '../../player/store';

const ROW = 'flex min-h-14 min-w-0 flex-1 items-center gap-3 px-4 text-left transition-colors hover:bg-white/5 lg:rounded-sm';

/** A search that found one specific thing: opens it (or plays the song) in one tap. */
function EntityRow({ entity }: { entity: RecentEntity }) {
  const body = (
    <>
      <Artwork src={entity.artworkUrl} shape={entity.round ? 'full' : 'sm'} size={40} className="size-10 shrink-0" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-body font-semibold text-fg">{entity.title}</span>
        <span className="truncate text-caption text-fg-2">{entity.subtitle}</span>
      </span>
    </>
  );
  if (entity.to)
    return (
      <Link to={entity.to} className={ROW}>
        {body}
      </Link>
    );
  const track = entity.track;
  return (
    <Pressable pressScale={0.985} onClick={() => track && usePlayerStore.getState().play([track], 0)} className={ROW}>
      {body}
    </Pressable>
  );
}

/** Recent queries: tap to re-run, swipe or tap x to remove, clear all. */
export function RecentSearches({ onPick }: { onPick: (q: string) => void }) {
  const items = useRecentSearches((s) => s.items);
  const entities = useRecentSearches((s) => s.entities);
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
            <SwipeRow actionLabel="Remove" actionIcon="close" direction="left" tone="danger" commitOnLand onCommit={() => remove(q)}>
              <div className="flex items-center">
                {entities[q.toLowerCase()] ? (
                  <EntityRow entity={entities[q.toLowerCase()]!} />                ) : (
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
