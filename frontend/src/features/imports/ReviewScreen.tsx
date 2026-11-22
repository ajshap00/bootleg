import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import type { SpotifyImportPreview, Track } from '../../api/types';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { VirtualList } from '../../ui/VirtualList';
import { toast } from '../../ui/toast';
import { useCommitSpotify } from './api';
import { ReviewRow } from './ReviewRow';
import { useImportStore } from './importStore';
import { decisionOf, effectiveTrack, isHighConfidence, sortForReview } from './reviewState';

export function ReviewScreen({ preview, onBack }: { preview: SpotifyImportPreview; onBack: () => void }) {
  const navigate = useNavigate();
  const commit = useCommitSpotify();
  const decisions = useImportStore((s) => s.decisions);
  const name = useImportStore((s) => s.name);
  const setName = useImportStore((s) => s.setName);
  const dispatch = useImportStore((s) => s.dispatch);
  const [expanded, setExpanded] = useState<number | null>(null);

  const rows = useMemo(() => sortForReview(preview.matches), [preview.matches]);
  const matched = preview.matches.filter((m) => m.match).length;
  const needReview = preview.matches.filter((m) => m.needsReview || !m.match).length;
  const highRows = useMemo(
    () => preview.matches.filter((m) => isHighConfidence(m) && decisionOf(decisions, m.row).status !== 'accepted').map((m) => m.row),
    [preview.matches, decisions],
  );

  const accepted = useMemo(() => {
    const out: Track[] = [];
    for (const m of preview.matches) {
      const d = decisionOf(decisions, m.row);
      const t = effectiveTrack(m, d);
      if (d.status === 'accepted' && t) out.push(t);
    }
    return out;
  }, [preview.matches, decisions]);

  const acceptHigh = () => {
    const before = decisions;
    const count = highRows.length;
    dispatch({ type: 'acceptHigh', rows: highRows });
    toast(`Accepted ${count} ${count === 1 ? 'song' : 'songs'}`, {
      action: { label: 'Undo', onClick: () => dispatch({ type: 'restore', state: before }) },
    });
  };

  const create = () => {
    commit.mutate(
      { name: name.trim(), tracks: accepted },
      {
        onSuccess: (p) => {
          useImportStore.getState().clear();
          toast(`Created ${p.name} with ${p.trackCount} songs`);
          void navigate(`/playlist/${p.id}`);
        },
      },
    );
  };

  const canCreate = accepted.length > 0 && name.trim().length > 0;

  return (
    <div className="pb-8">
      <div className="sticky top-0 z-10 flex flex-col gap-3 border-b border-line bg-bg/90 px-2 pt-[calc(var(--safe-top)+8px)] pb-3 backdrop-blur lg:px-8 lg:pt-6">
        <div className="flex items-center gap-1">
          <IconButton icon="chevron-left" label="Back to import" onClick={onBack} />
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            aria-label="Playlist name"
            placeholder="Playlist name"
            className="min-h-11 min-w-0 flex-1 rounded-md bg-transparent px-2 text-title font-extrabold text-fg outline-none placeholder:text-fg-3 focus:bg-surface-high"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-2">
          <p className="text-caption text-fg-2" aria-live="polite">
            <span className="font-semibold text-fg">{matched}</span> matched,{' '}
            <span className="font-semibold text-fg">{needReview}</span> need review ·{' '}
            <span className="font-semibold text-fg">{accepted.length}</span> selected
          </p>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Button size="sm" variant="secondary" icon="check" className="flex-1 whitespace-nowrap sm:flex-none" disabled={highRows.length === 0} onClick={acceptHigh}>
              Accept matches
            </Button>
            <Button
              size="sm"
              variant="accent"
              className="flex-1 whitespace-nowrap disabled:bg-surface-high disabled:text-fg-3 disabled:opacity-100 sm:flex-none"
              loading={commit.isPending}
              disabled={!canCreate}
              onClick={create}
            >
              Create ({accepted.length})
            </Button>
          </div>
        </div>
        {commit.isError && <p role="alert" className="px-2 text-caption text-danger">{commit.error.message}</p>}
      </div>

      <VirtualList
        items={rows}
        estimateSize={150}
        getKey={(m) => m.row}
        renderItem={(m) => (
          <ReviewRow
            match={m}
            decision={decisionOf(decisions, m.row)}
            expanded={expanded === m.row}
            onToggleExpand={() => setExpanded((cur) => (cur === m.row ? null : m.row))}
            onStatus={(status) => dispatch({ type: 'set', row: m.row, status })}
            onPick={(track) => dispatch({ type: 'pick', row: m.row, track })}
          />
        )}
      />
    </div>
  );
}
