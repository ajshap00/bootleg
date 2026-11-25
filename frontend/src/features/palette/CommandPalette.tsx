import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { Track } from '../../api/types';
import { useLikes, usePlaylists, useSavedAlbums, useSavedArtists, useSearch } from '../../api/queries';
import { usePlayerStore } from '../../player/store';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import type { IconName } from '../../ui/Icons';
import { Skeleton } from '../../ui/Skeleton';
import { cn } from '../../ui/cn';
import { useDebounced } from '../search/useDebounced';
import { useRecentSearches } from '../search/recentStore';
import { Dialog } from './Dialog';
import { fuzzyScore } from './fuzzy';
import { plural } from '../album/format';

interface Item {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  icon?: IconName;
  art?: string | null;
  round?: boolean;
  run: () => void;
}

const NAV: { title: string; to: string; icon: IconName }[] = [
  { title: 'Home', to: '/', icon: 'home' },
  { title: 'Search', to: '/search', icon: 'search' },
  { title: 'Library', to: '/library', icon: 'library' },
  { title: 'Liked Songs', to: '/library/liked', icon: 'heart' },
  { title: 'History', to: '/library/history', icon: 'clock' },
  { title: 'Stats', to: '/stats', icon: 'clock' },
  { title: 'Import', to: '/import', icon: 'plus' },
  { title: 'Settings', to: '/settings', icon: 'settings' },
];

const GROUP_ORDER = ['Go to', 'Playlists', 'Recent searches', 'Library', 'Songs', 'Albums', 'Artists'];
/** Once live results are in, they lead and recent searches sink. */
const LIVE_ORDER = ['Artists', 'Songs', 'Albums', 'Library', 'Go to', 'Playlists', 'Recent searches'];
const LOCAL_LIMIT = 4;

function rank<T>(query: string, list: T[], text: (x: T) => string, limit: number): T[] {
  if (!query.trim()) return list.slice(0, limit);
  return list
    .map((x) => ({ x, s: fuzzyScore(query, text(x)) }))
    .filter((r) => r.s >= 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((r) => r.x);
}

/** Mount only while open so its queries stay idle otherwise. */
function PaletteBody({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const debounced = useDebounced(query.trim(), 250);
  const liveTerm = debounced.length >= 2 ? debounced : '';
  const live = useSearch(liveTerm);
  const playlists = usePlaylists().data;
  const albums = useSavedAlbums().data;
  const artists = useSavedArtists().data;
  const likes = useLikes().data;
  const recents = useRecentSearches((s) => s.items);
  const listRef = useRef<HTMLDivElement>(null);
  const uid = useId();
  const listId = `${uid}-list`;
  const optionId = (i: number) => `${uid}-opt-${i}`;

  const items = useMemo<Item[]>(() => {
    const go = (to: string) => () => void navigate(to);
    const play = (tracks: Track[], i: number, label: string) => () =>
      usePlayerStore.getState().play(tracks.slice(), i, { kind: 'search', label });
    const out: Item[] = [];
    const q = query;

    for (const n of rank(q, NAV, (x) => x.title, q.trim() ? 4 : NAV.length))
      out.push({ id: `nav:${n.to}`, group: 'Go to', title: n.title, icon: n.icon, run: go(n.to) });
    for (const p of rank(q, playlists ?? [], (x) => x.name, q.trim() ? LOCAL_LIMIT : 5))
      out.push({
        id: `pl:${p.id}`,
        group: 'Playlists',
        title: p.name,
        subtitle: plural(p.trackCount, 'song'),
        art: p.coverUrl ?? p.mosaic[0],
        icon: 'library',
        run: go(`/playlist/${p.id}`),
      });
    for (const r of rank(q, recents, (x) => x, q.trim() ? LOCAL_LIMIT : 5))
      out.push({ id: `recent:${r}`, group: 'Recent searches', title: r, icon: 'clock', run: go(`/search?q=${encodeURIComponent(r)}`) });

    if (q.trim()) {
      for (const a of rank(q, albums ?? [], (x) => `${x.title} ${x.artist}`, LOCAL_LIMIT))
        out.push({
          id: `salbum:${a.browseId}`,
          group: 'Library',
          title: a.title,
          subtitle: `Album · ${a.artist}`,
          art: a.artworkUrl,
          run: go(a.kind === 'playlist' ? `/ytplaylist/${a.browseId}` : `/album/${a.browseId}`),
        });
      for (const a of rank(q, artists ?? [], (x) => x.name, LOCAL_LIMIT))
        out.push({ id: `sartist:${a.browseId}`, group: 'Library', title: a.name, subtitle: 'Artist', art: a.artworkUrl, round: true, run: go(`/artist/${a.browseId}`) });
      const liked = likes ?? [];
      for (const t of rank(q, liked, (x) => `${x.title} ${x.artist}`, LOCAL_LIMIT))
        out.push({
          id: `liked:${t.id}`,
          group: 'Library',
          title: t.title,
          subtitle: `Liked · ${t.artist}`,
          art: t.artworkUrl,
          run: play(liked, liked.indexOf(t), 'Liked Songs'),
        });

      const res = liveTerm ? live.data : undefined;
      if (res) {
        const label = `Search: ${res.query}`;
        res.songs.slice(0, 5).forEach((t, i) =>
          out.push({ id: `song:${t.id}`, group: 'Songs', title: t.title, subtitle: t.artist, art: t.artworkUrl, run: play(res.songs, i, label) }),
        );
        for (const a of res.albums.slice(0, 3))
          out.push({
            id: `album:${a.browseId}`,
            group: 'Albums',
            title: a.title,
            subtitle: `${a.kind === 'playlist' ? 'Playlist' : 'Album'} · ${a.artist}`,
            art: a.artworkUrl,
            run: go(a.kind === 'playlist' ? `/ytplaylist/${a.browseId}` : `/album/${a.browseId}`),
          });
        for (const a of res.artists.slice(0, 3))
          out.push({ id: `artist:${a.browseId}`, group: 'Artists', title: a.name, subtitle: 'Artist', art: a.artworkUrl, round: true, run: go(`/artist/${a.browseId}`) });
      }
    }
    const order = q.trim() && liveTerm && live.data ? LIVE_ORDER : GROUP_ORDER;
    return out.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  }, [query, playlists, albums, artists, likes, recents, live.data, liveTerm, navigate]);

  const cur = Math.max(0, Math.min(active, items.length - 1));
  useEffect(() => {
    document.getElementById(`${uid}-opt-${cur}`)?.scrollIntoView({ block: 'nearest' });
  }, [cur, uid]);

  const choose = (item: Item | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(items.length ? (cur + 1) % items.length : 0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(items.length ? (cur - 1 + items.length) % items.length : 0);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(items[cur]);
    } else if (e.key === 'Tab') {
      e.preventDefault();
    }
  };

  const searching = !!liveTerm && live.isFetching && !live.data?.songs.length;

  return (
    <>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Icon name="search" size={20} className="shrink-0 text-fg-3" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={items.length ? optionId(cur) : undefined}
          aria-autocomplete="list"
          aria-label="Search commands, songs, albums and artists"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Search or jump to…"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="h-14 min-w-0 flex-1 bg-transparent text-sub text-fg outline-none placeholder:text-fg-3"
        />
        <kbd className="hidden shrink-0 rounded-sm border border-line-strong px-1.5 py-0.5 text-micro font-semibold text-fg-3 sm:block">Esc</kbd>
      </div>
      <div ref={listRef} id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        {items.map((item, i) => {
          const header = i === 0 || items[i - 1]?.group !== item.group ? item.group : null;
          return (
            <div key={item.id} role="presentation">
              {header && (
                <div role="presentation" className="px-3 pt-3 pb-1 text-micro font-semibold uppercase tracking-wide text-fg-3">
                  {header}
                </div>
              )}
              <div
                id={optionId(i)}
                role="option"
                aria-selected={i === cur}
                onMouseMove={() => i !== cur && setActive(i)}
                onClick={() => choose(item)}
                className={cn(
                  'flex min-h-12 cursor-pointer items-center gap-3 rounded-md px-3 py-1.5 active:scale-[0.99]',
                  i === cur ? 'bg-surface-high' : '',
                )}
              >
                {item.art || !item.icon ? (
                  <Artwork src={item.art} shape={item.round ? 'full' : 'sm'} size={36} />
                ) : (
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-high text-fg-2">
                    <Icon name={item.icon} size={18} />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body font-medium text-fg">{item.title}</div>
                  {item.subtitle && <div className="truncate text-caption text-fg-2">{item.subtitle}</div>}
                </div>
                {i === cur && <span className="hidden shrink-0 text-micro font-semibold text-fg-3 sm:block">Enter</span>}
              </div>
            </div>
          );
        })}
        {searching && (
          <div className="flex flex-col gap-2 p-3" aria-hidden="true">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-4/5" />
          </div>
        )}
        {!items.length && !searching && (
          <p className="px-4 py-10 text-center text-body text-fg-2">
            {query.trim() ? `No results for “${query.trim()}”` : 'Type to search'}
          </p>
        )}
        <div role="status" aria-live="polite" className="sr-only">
          {items.length} results
        </div>
      </div>
    </>
  );
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Command palette">
      {open && <PaletteBody onClose={onClose} />}
    </Dialog>
  );
}
