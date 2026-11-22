import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useHistory } from '../../api/queries';
import type { HistoryEntry, Track } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { IconButton } from '../../ui/IconButton';
import { SkeletonTrackRow } from '../../ui/Skeleton';
import { VirtualList } from '../../ui/VirtualList';
import { TrackRow } from '../tracks';
import { dayLabel, relativeTime } from './format';

const CONTEXT: PlaybackContext = { kind: 'history', label: 'Recently played', route: '/library/history' };
const LIMIT = 500;

type Row =
  | { type: 'day'; key: string; label: string }
  | { type: 'entry'; key: string; entry: HistoryEntry; index: number };

function buildRows(entries: HistoryEntry[]): Row[] {
  const rows: Row[] = [];
  let last = '';
  entries.forEach((entry, index) => {
    const label = dayLabel(entry.playedAt);
    if (label !== last) {
      last = label;
      rows.push({ type: 'day', key: `d:${label}`, label });
    }
    rows.push({ type: 'entry', key: `e:${entry.id}`, entry, index });
  });
  return rows;
}

/** /library/history */
export function HistoryPage() {
  const navigate = useNavigate();
  const q = useHistory(LIMIT);
  const entries = q.data;
  const rows = useMemo(() => (entries ? buildRows(entries) : []), [entries]);
  const tracks = useMemo<Track[]>(() => (entries ?? []).map((e) => e.track), [entries]);

  return (
    <div className="pb-8">
      <div className="flex items-center gap-1 px-2 pt-[calc(var(--safe-top)+8px)] pb-2 lg:px-8 lg:pt-8">
        <IconButton icon="chevron-left" label="Back" className="lg:hidden" onClick={() => void navigate(-1)} />
        <h1 className="text-display font-extrabold text-fg">Recently played</h1>
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !entries ? (
        <div aria-hidden="true">
          {Array.from({ length: 10 }, (_, i) => (
            <SkeletonTrackRow key={i} />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <EmptyState
          icon="clock"
          title="Nothing played yet"
          description="Songs you listen to will collect here, grouped by day."
          action={<Button variant="primary" icon="search" onClick={() => void navigate('/search')}>Find music</Button>}
        />
      ) : (
        <VirtualList
          items={rows}
          estimateSize={64}
          getKey={(r) => r.key}
          renderItem={(r) =>
            r.type === 'day' ? (
              <h2 className="flex min-h-11 items-end px-4 pt-3 pb-1 text-heading font-bold text-fg lg:px-8">{r.label}</h2>
            ) : (
              <TrackRow
                track={r.entry.track}
                onPlay={() => usePlayerStore.getState().play(tracks.slice(), r.index, CONTEXT)}
                trailing={<span className="tabular shrink-0 text-caption text-fg-3">{relativeTime(r.entry.playedAt)}</span>}
              />
            )
          }
        />
      )}
    </div>
  );
}
