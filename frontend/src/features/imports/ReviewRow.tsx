import { motion } from 'motion/react';
import type { SpotifyMatch, Track } from '../../api/types';
import { springs, useIsReducedMotion } from '../../design/motion';
import { usePlayerStore } from '../../player/store';
import { trackDuration } from '../tracks/duration';
import { Artwork } from '../../ui/Artwork';
import { Icon } from '../../ui/Icons';
import { IconButton } from '../../ui/IconButton';
import { LabelChip } from '../../ui/LabelChip';
import { Pressable } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { effectiveTrack } from './reviewState';
import type { Decision, Status } from './reviewState';
import { confidenceLabel } from './utils';

const PREVIEW_CONTEXT = { kind: 'other', label: 'Import preview' } as const;

function preview(track: Track): void {
  usePlayerStore.getState().play([track], 0, PREVIEW_CONTEXT);
}

function TrackLine({ track }: { track: Track }) {
  const duration = trackDuration(track.duration);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <Artwork src={track.artworkUrl} shape="sm" size={44} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-body font-semibold text-fg">{track.title}</p>
        <div className="flex items-center gap-1.5">
          {track.labels
            .filter((l) => l !== 'official')
            .slice(0, 2)
            .map((l) => (
              <LabelChip key={l} label={l} />
            ))}
          <span className="truncate text-caption text-fg-2">{track.artist}</span>
        </div>
      </div>
      {duration && <span className="tabular shrink-0 text-caption text-fg-3">{duration}</span>}
    </div>
  );
}

function ConfidenceMeter({ value }: { value: number }) {
  const reduce = useIsReducedMotion();
  const low = value < 0.7;
  return (
    <div className="flex items-center gap-2" role="meter" aria-valuemin={0} aria-valuemax={1} aria-valuenow={value} aria-label="Match confidence">
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-white/10">
        <motion.div
          className={cn('h-full w-full origin-left rounded-full', low ? 'bg-danger' : 'bg-success')}
          initial={false}
          animate={{ scaleX: Math.max(0.03, value) }}
          transition={reduce ? { duration: 0 } : springs.smooth}
        />
      </div>
      <span className="tabular text-micro font-semibold text-fg-2">{confidenceLabel(value)}</span>
    </div>
  );
}

export interface ReviewRowProps {
  match: SpotifyMatch;
  /** Where the original row came from: "Spotify" (default) or "Apple Music". */
  sourceLabel?: string;
  decision: Decision;
  expanded: boolean;
  onToggleExpand: () => void;
  onStatus: (s: Status) => void;
  onPick: (t: Track) => void;
}

export function ReviewRow({ match, sourceLabel = 'Spotify', decision, expanded, onToggleExpand, onStatus, onPick }: ReviewRowProps) {
  const track = effectiveTrack(match, decision);
  const flagged = (match.needsReview || !match.match) && decision.status === 'pending';
  const options = [match.match, ...match.alternatives].filter(
    (t, i, all): t is Track => !!t && all.findIndex((x) => x?.id === t.id) === i,
  );
  const { status } = decision;

  return (
    <div className="px-4 py-1 lg:px-8">
      <div
        className={cn(
          'flex flex-col gap-2 rounded-md border p-3 transition-colors',
          flagged ? 'border-accent/50 bg-accent-soft' : 'border-line bg-surface',
          status === 'skipped' && 'opacity-50',
        )}
      >
        <p className="flex items-center gap-1.5 text-caption text-fg-3">
          {match.query.local && (
            <span className="inline-flex h-[18px] shrink-0 items-center rounded-xs bg-white/10 px-1.5 text-micro font-semibold uppercase text-fg-2">
              Local file
            </span>
          )}
          <span className="truncate">
            {sourceLabel}: <span className="text-fg-2">{match.query.title}</span> · {match.query.artist}
          </span>
        </p>
        <div className="flex items-center gap-1">
          {track ? <TrackLine track={track} /> : <p className="min-w-0 flex-1 text-body text-fg-2">No match found</p>}
          <IconButton
            icon="close"
            label={status === 'skipped' ? 'Undo skip' : 'Skip'}
            active={status === 'skipped'}
            variant={status === 'skipped' ? 'filled' : 'ghost'}
            onClick={() => onStatus(status === 'skipped' ? 'pending' : 'skipped')}
          />
          <IconButton
            icon="check"
            label={status === 'accepted' ? 'Accepted' : 'Accept'}
            active={status === 'accepted'}
            variant={status === 'accepted' ? 'accent' : 'filled'}
            disabled={!track}
            onClick={() => onStatus(status === 'accepted' ? 'pending' : 'accepted')}
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          {decision.pick ? (
            <span className="text-micro font-semibold text-fg-2">Your pick</span>
          ) : (
            <ConfidenceMeter value={match.confidence} />
          )}
          {options.length > 0 && (
            <Pressable
              pressScale={0.95}
              aria-expanded={expanded}
              onClick={onToggleExpand}
              className="-my-1 inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-caption font-semibold text-fg-2 hover:bg-white/5 hover:text-fg"
            >
              Alternatives
              <Icon name="chevron-down" size={16} className={cn('transition-transform', expanded && 'rotate-180')} />
            </Pressable>
          )}
        </div>
        {expanded && (
          <ul className="flex flex-col border-t border-line pt-2" aria-label="Alternatives">
            {options.map((t) => {
              const chosen = track?.id === t.id;
              return (
                <li key={t.id} className="flex items-center gap-1">
                  <IconButton icon="play" label={`Preview ${t.title}`} iconSize={18} onClick={() => preview(t)} />
                  <Pressable
                    pressScale={0.985}
                    onClick={() => onPick(t)}
                    aria-pressed={chosen}
                    className="flex min-h-14 min-w-0 flex-1 items-center gap-2 rounded-sm px-1 text-left hover:bg-white/5"
                  >
                    <TrackLine track={t} />
                    <Icon name="check" size={18} className={cn('shrink-0', chosen ? 'text-accent' : 'invisible')} />
                  </Pressable>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
