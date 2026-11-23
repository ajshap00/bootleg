import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { AnimatePresence, motion } from 'motion/react';
import { useQueryClient } from '@tanstack/react-query';
import { useIsOffline } from '../../api/connectivity';
import { prefetchSearch, useSearch, useSearchSoundcloud, useSearchYoutube, useSuggest } from '../../api/queries';
import { fadeFast } from '../../design/motion';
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

const URL_DEBOUNCE_MS = 250;
const SUGGEST_DEBOUNCE_MS = 120;
const DESKTOP_QUERY = '(min-width: 1024px)';
// Hover must rest this long on a suggestion before it prefetches (each search costs 5 upstream calls).
const PREFETCH_DWELL_MS = 200;

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [value, setValue] = useState(q);
  const [focused, setFocused] = useState(false);
  // Last term the user explicitly committed (Enter, suggestion, result tap); suggestions hide for it.
  const [committed, setCommitted] = useState(q);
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

  const queryClient = useQueryClient();
  const dwell = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(dwell.current), []);
  const search = useSearch(q);
  // Plain-YouTube results load after the main results, for the query those results answer.
  const youtube = useSearchYoutube(search.data?.query ?? '');
  const soundcloud = useSearchSoundcloud(search.data?.query ?? '');
  const results = useUnifiedResults(
    search.data,
    { data: soundcloud.data, pending: soundcloud.isPending },
    { data: youtube.data, pending: youtube.isPending },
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
    if (!names.includes(want)) return;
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
  const suggestTerm = useDebounced(value.trim(), SUGGEST_DEBOUNCE_MS);
  const suggest = useSuggest(suggestTerm);
  const trimmed = value.trim();
  const suggestions = focused && trimmed && trimmed !== committed ? (suggest.data ?? []).slice(0, 6) : [];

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
    setCommitted(t);
    setParams(t ? { q: t } : {}, { replace: true });
    if (t) addRecent(t);
    inputRef.current?.blur();
  };

  const hasQuery = q.length > 0;
  const showRecents = !value.trim() && !hasQuery;
  const dipped = search.isPlaceholderData || (hasQuery && search.isFetching && !!search.data && search.data.query !== q);
  const noResults = !!results && !search.isPlaceholderData && results.empty;
  const showChips = !offline && !showRecents && !!results && !noResults && !(search.isError && !search.data);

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
              className="min-w-0 flex-1 bg-transparent text-[17px] text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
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

          <AnimatePresence>
            {suggestions.length > 0 && (
              <motion.ul
                role="listbox"
                aria-label="Suggestions"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={fadeFast}
                className="absolute inset-x-0 top-full z-20 mt-2 overflow-hidden rounded-lg bg-elevated py-1 shadow-xl ring-1 ring-white/10"
              >
                {suggestions.map((s) => (
                  <li key={s} role="option" aria-selected={false}>
                    <Pressable
                      pressScale={0.99}
                      onPointerEnter={() => {
                        window.clearTimeout(dwell.current);
                        dwell.current = window.setTimeout(() => prefetchSearch(queryClient, s), PREFETCH_DWELL_MS);
                      }}
                      onPointerLeave={() => window.clearTimeout(dwell.current)}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        prefetchSearch(queryClient, s);
                      }}
                      onClick={() => run(s)}
                      className="flex min-h-11 w-full items-center gap-3 px-5 text-left transition-colors hover:bg-white/5"
                    >
                      <Icon name="search" size={16} className="shrink-0 text-fg-3" />
                      <span className="truncate text-body text-fg">{s}</span>
                    </Pressable>
                  </li>
                ))}
              </motion.ul>
            )}
          </AnimatePresence>
        </form>
        {showChips && results && <SearchChips active={chip} counts={results.counts} onPick={pickChip} />}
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
                onInteract={() => {
                  setCommitted(q);
                  addRecent(q);
                }} />
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
