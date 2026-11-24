import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useHistory } from '../../api/queries';
import type { HistoryEntry, Track } from '../../api/types';
import { usePlayerStore } from '../../player/store';
import type { PlaybackContext } from '../../player/store';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { SkeletonTrackRow } from '../../ui/Skeleton';
import { VirtualList } from '../../ui/VirtualList';
import { TrackRow, TrackTableHeader, useTrackColumns } from '../tracks';
import { cn } from '../../ui/cn';
import { LIST_PAD } from '../../ui/collectionLayout';
import { PageHeader } from '../../ui/PageHeader';
import { dayLabel } from './format';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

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
  useDocumentTitle('Recently played');
  const navigate = useNavigate();
  const columns = useTrackColumns(true);
  const q = useHistory(LIMIT);
  const entries = q.data;
  const rows = useMemo(() => (entries ? buildRows(entries) : []), [entries]);
  const tracks = useMemo<Track[]>(() => (entries ?? []).map((e) => e.track), [entries]);

  return (
    <div className="pb-8">
      <div className="px-4 pt-[calc(var(--safe-top)+8px)] lg:px-8 lg:pt-8">
        <PageHeader title="Recently played" />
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
        <>
          {columns && <TrackTableHeader columns={columns} className={LIST_PAD} />}
          <VirtualList
            items={rows}
            estimateSize={64}
            className={columns ? LIST_PAD : undefined}
            getKey={(r) => r.key}
            renderItem={(r) =>
              r.type === 'day' ? (
                <h2 className={cn('flex min-h-11 items-end pt-3 pb-1 text-heading font-bold text-fg', columns ? 'px-3' : 'px-4 lg:px-8')}>
                  {r.label}
                </h2>
              ) : (
                <TrackRow
                  track={r.entry.track}
                  index={r.index}
                  columns={columns}
                  onPlay={() => usePlayerStore.getState().play(tracks.slice(), r.index, CONTEXT)}
                />
              )
            }
          />
        </>
      )}
    </div>
  );
}
