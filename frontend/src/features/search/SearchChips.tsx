import { Pressable } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import type { Chip } from './useUnifiedResults';

const LABELS: Record<Chip, string> = {
  all: 'All',
  songs: 'Songs',
  artists: 'Artists',
  albums: 'Albums',
  sets: 'Sets/Mixtapes',
  playlists: 'Playlists',
  soundcloud: 'SoundCloud',
  youtube: 'YouTube',
};
const ORDER = Object.keys(LABELS) as Chip[];
/** Filter chips under the search field. Chips with nothing to show are hidden. */
export function SearchChips({ active, counts, onPick }: { active: Chip; counts: Record<Chip, number>; onPick: (c: Chip) => void }) {
  return (
    <div role="toolbar" aria-label="Filter results" className="no-scrollbar -mx-4 mt-1.5 -mb-1 flex gap-2 overflow-x-auto px-4 lg:-mx-8 lg:px-8">
      {ORDER.filter((c) => c === 'all' || counts[c] > 0).map((c) => (
        <Pressable
          key={c}
          aria-pressed={active === c}
          pressScale={0.94}
          onClick={() => onPick(c)}
          // 44 px tall button (the tap area) around a 36 px pill.
          className="inline-flex h-11 shrink-0 items-center rounded-full"
        >
          <span
            className={cn(
              'inline-flex h-9 items-center rounded-full px-4 text-caption font-semibold transition-colors duration-150',
              active === c ? 'fill-solid' : 'fill-glass text-fg',
            )}
          >
            {LABELS[c]}
          </span>
        </Pressable>
      ))}
    </div>
  );
}
