import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useIsOffline } from '../../api/connectivity';
import { useSearch, useSearchPersonal, useSearchSoundcloud, useSearchUnreleased, useSearchYoutube, useTaste } from '../../api/queries';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Icon } from '../../ui/Icons';
import { Pressable, PressableLink } from '../../ui/Pressable';
import { RecentSearches } from './RecentSearches';
import { SearchChips } from './SearchChips';
import { useSearchChip } from './useSearchChip';
import { describe, unpack } from './topResultView';
import { SearchResultsSkeleton, SearchResultsView } from './SearchResults';
import { useRecentSearches } from './recentStore';
import { useDebounced } from './useDebounced';
import { useUnifiedResults } from './useUnifiedResults';
import { pageScroller } from '../../layout/pageScroll';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

const URL_DEBOUNCE_MS = 250;
const DESKTOP_QUERY = '(min-width: 1024px)';

export function SearchPage() {
  useDocumentTitle('Search');
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [value, setValue] = useState(q);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const addRecent = useRecentSearches((s) => s.add);
  const offline = useIsOffline();

  // Keep the field in step when the URL changes from outside (back/forward).
  const lastPushed = useRef(q);
  useEffect(() => {
    if (q !== lastPushed.current) {
      lastPushed.current = q;
      setValue(q);
    }
  }, [q]);

  // Debounced field value -> URL (replace, so Back leaves the page rather than stepping through keystrokes).
  const debounced = useDebounced(value.trim(), URL_DEBOUNCE_MS);
  useEffect(() => {
    if (debounced === lastPushed.current) return;
    lastPushed.current = debounced;
    setParams(debounced ? { q: debounced } : {}, { replace: true });
  }, [debounced, setParams]);

  useEffect(() => {
    if (!q && window.matchMedia(DESKTOP_QUERY).matches) inputRef.current?.focus();
    // Autofocus once on mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const search = useSearch(q);
  // Plain-YouTube results load after the main results, for the query those results answer.
  const youtube = useSearchYoutube(search.data?.query ?? '');
  const soundcloud = useSearchSoundcloud(search.data?.query ?? '');
  // Personal ranking: the taste profile (preloaded at app start) and the user's own and unreleased
  // matches, fired with the main search on the typed query. Any failure ranks as without them.
  const taste = useTaste();
  const personal = useSearchPersonal(q);
  const unreleased = useSearchUnreleased(q);
  const results = useUnifiedResults(
    search.data,
    { data: soundcloud.data, pending: soundcloud.isPending },
    { data: youtube.data, pending: youtube.isPending },
    {
      taste: taste.data ?? null,
      library: { data: personal.data, pending: personal.isPending },
      unreleased: { data: unreleased.data, pending: unreleased.isPending },
    },
  );
  const [chipPick, setChip] = useSearchChip(q);
  const chip = results && (chipPick === 'all' || results.counts[chipPick] > 0) ? chipPick : 'all';
  // A search that names one specific thing (the top pick's title, or title + artist, equals the query)
  // becomes a direct link in recents: artist/album/mixtape/playlist open, a song plays.
  const setRecentEntity = useRecentSearches((s) => s.setEntity);
  const topPick = results?.top ?? null;
  useEffect(() => {
    if (!topPick || !q) return;
    const { top } = unpack(topPick);
    const v = describe(top);
    const norm = (x: string) => x.toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
    const who = top.type === 'track' ? top.track.artist : top.type === 'album' ? top.album.artist : '';
    const main = who.split(/,| & | x /i)[0] ?? '';
    const want = norm(q);
    const names = [v.title, `${v.title} ${main}`, `${main} ${v.title}`, `${v.title} ${who}`, `${who} ${v.title}`].map(norm);
    // A tapped result already decided this row; the automatic guess never overrides it.
    if (useRecentSearches.getState().entities[q.trim().toLowerCase()]) return;
    // Artists also match on a leading part of the name ("kendrick" -> Kendrick Lamar).
    const artistPrefix = top.type === 'artist' && want.length >= 3 && norm(v.title).startsWith(want);
    if (!names.includes(want) && !artistPrefix) return;
    setRecentEntity(q, {
      title: v.title,
      subtitle: v.subtitle,
      artworkUrl: v.art,
      round: v.round,
      to: v.to,
      track: top.type === 'track' ? top.track : undefined,
    });
  }, [topPick, q, setRecentEntity]);
  const pickChip = (c: typeof chip) => {
    setChip(c);
    const scroller = pageScroller();
    if (scroller.scrollTop > 0) scroller.scrollTo({ top: 0 });
  };

  // Dismiss the list on page scroll.
  useEffect(() => {
    if (!focused) return;
    const hide = () => setFocused(false);
    const scroller = pageScroller();
    scroller.addEventListener('scroll', hide, { passive: true });
    return () => scroller.removeEventListener('scroll', hide);
  }, [focused]);

  const run = (term: string) => {
    const t = term.trim();
    setValue(t);
    lastPushed.current = t;
    setParams(t ? { q: t } : {}, { replace: true });
    if (t) addRecent(t);
    inputRef.current?.blur();
  };

  const hasQuery = q.length > 0;
  const showRecents = !value.trim() && !hasQuery;
  const dipped = search.isPlaceholderData || (hasQuery && search.isFetching && !!search.data && search.data.query !== q);
  const noResults = !!results && !search.isPlaceholderData && results.empty;
  const showChips = !offline && !showRecents && !!results && !noResults && !(search.isError && !search.data);
  const reserveChips = !offline && !showRecents && !results && !search.isError;

  return (
    <div className="px-4 pb-8 lg:px-8">
      <h1 className="pt-[calc(var(--safe-top)+20px)] pb-3 text-display font-extrabold text-fg lg:pt-8 lg:pb-4">
        Search
      </h1>

      <div className="glass sticky top-[var(--safe-top)] z-10 -mx-4 px-4 pt-2 pb-3 lg:top-0 lg:-mx-8 lg:px-8">
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            run(value);
          }}
          className="relative"
        >
          <div className="flex h-14 items-center gap-3 rounded-full bg-white/8 px-5 ring-1 ring-white/10 transition-shadow focus-within:ring-accent lg:h-12">
            <Icon name="search" size={22} className="shrink-0 text-fg-2" />
            <input
              ref={inputRef}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setFocused(true);
              }}
              onFocus={() => setFocused(true)}
              onBlur={() => setTimeout(() => setFocused(false), 120)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setFocused(false);
              }}
              type="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Songs, artists, mixtapes"
              aria-label="Search"
              className="h-full min-w-0 flex-1 bg-transparent text-[17px] leading-normal text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
            />
            {value && (
              <Pressable
                aria-label="Clear search"
                onClick={() => {
                  setValue('');
                  inputRef.current?.focus();
                }}
                className="tap -mr-3 flex shrink-0 items-center justify-center text-fg-2 hover:text-fg"
              >
                <Icon name="close" size={20} />
              </Pressable>
            )}
          </div>

        </form>
        {showChips && results ? (
          <SearchChips active={chip} counts={results.counts} onPick={pickChip} />
        ) : (
          // While the first results load, the chip row's height is kept, so they do not push the page down.
          reserveChips && <div aria-hidden="true" className="mt-1.5 -mb-1 h-11" />
        )}
      </div>

      {offline && (
        <EmptyState
          icon="offline"
          title="You're offline"
          description="Search needs a connection. Your downloaded music is in your Library."
          action={
            <PressableLink to="/library/downloads" className="fill-solid inline-flex min-h-11 items-center rounded-full px-6 text-body font-semibold">
              Go to Downloads
            </PressableLink>
          }
        />
      )}

      {!offline && showRecents && (
        <div className="pt-2">
          <RecentSearches onPick={run} />
          <EmptyState
            icon="search"
            title="Find anything"
            description="Songs, albums, artists, playlists, plus mixtapes, live sets and fan uploads from YouTube."
            className="py-12"
          />
        </div>
      )}

      {!offline && !showRecents && (
        <div className="pt-1">
          {search.isError && !search.data ? (
            <ErrorState title="Search failed" error={search.error} onRetry={() => void search.refetch()} />
          ) : search.isPending && hasQuery ? (
            <SearchResultsSkeleton />
          ) : noResults ? (
            <EmptyState icon="search" title={`No results for "${q}"`} description="Check the spelling or try a different search." />
          ) : results ? (
            <div aria-busy={dipped}>
              <div
                aria-hidden="true"
                className={`mb-2 h-0.5 rounded-full bg-accent/70 transition-opacity duration-200 ${dipped ? 'animate-pulse opacity-100' : 'opacity-0'}`}
              />
              <SearchResultsView
                results={results}
                chip={chip}
                onChip={pickChip}
                onInteract={(entity) => {
                  addRecent(q);
                  // The result you actually opened or played is what this search's recent row links to.
                  if (entity) setRecentEntity(q, entity);
                }} />
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
