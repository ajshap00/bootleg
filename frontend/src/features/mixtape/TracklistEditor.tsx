import { useMemo, useState } from 'react';
import type { Mixtape, MixtapeEntry } from '../../api/types';
import { formatTime } from '../../player/format';
import { useProgress } from '../../player/progress';
import { usePlayerStore } from '../../player/store';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { toast } from '../../ui/toast';
import { Modal } from '../playlists/Modal';
import { normalizeTime, parseDescription, parseTime } from './time';
import { plural } from '../album/format';

interface Row {
  key: number;
  time: string;
  artist: string;
  title: string;
}

const MIN_ENTRIES = 2;
let rowKey = 0;
const makeRow = (e?: MixtapeEntry): Row => ({
  key: rowKey++,
  time: e ? formatTime(e.start) : '',
  artist: e?.artist ?? '',
  title: e?.title ?? '',
});
const field =
  'min-h-11 min-w-0 rounded-lg border border-line bg-surface px-3 text-[16px] text-fg placeholder:text-fg-3 focus:border-accent focus:outline-none';

export interface TracklistEditorProps {
  mixtape: Mixtape;
  open: boolean;
  onClose: () => void;
  /** Resolves true once the server accepted the tracklist; false on failure (the owner shows the error toast). */
  onSave: (entries: MixtapeEntry[]) => Promise<boolean>;
  /** Resolves true once the manual tracklist was removed. */
  onReset: () => Promise<boolean>;
  saving: boolean;
  resetting: boolean;
}

/** Sheet on mobile, dialog on desktop. */
export function TracklistEditor({ mixtape, open, onClose, ...actions }: TracklistEditorProps) {
  return (
    <Modal open={open} onClose={onClose} title="Edit tracklist">
      <EditorBody mixtape={mixtape} onClose={onClose} {...actions} />
    </Modal>
  );
}

function EditorBody({ mixtape, onClose, onSave: save, onReset: reset, saving, resetting }: Omit<TracklistEditorProps, 'open'>) {
  const [rows, setRows] = useState<Row[]>(() => (mixtape.entries.length ? mixtape.entries.map(makeRow) : [makeRow({ start: 0, title: '' })]));
  const [paste, setPaste] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<number>>(new Set());
  const touch = (key: number) => setTouched((t) => (t.has(key) ? t : new Set(t).add(key)));
  const playingThis = usePlayerStore((s) => s.current?.track.videoId === mixtape.videoId);

  const errors = useMemo(() => {
    const starts = rows.map((r) => parseTime(r.time));
    return rows.map((r, i) => {
      const t = starts[i] ?? null;
      if (t === null) return 'Use m:ss or h:mm:ss';
      if (mixtape.duration > 0 && t >= mixtape.duration) return `Must be before ${formatTime(mixtape.duration)}`;
      const prev = i > 0 ? starts[i - 1] : null;
      if (prev !== null && prev !== undefined && t <= prev) return 'Must be after the previous start';
      if (!r.title.trim()) return 'Title is required';
      return null;
    });
  }, [rows, mixtape.duration]);
  const tooFew = rows.length < MIN_ENTRIES;
  const valid = !tooFew && errors.every((e) => e === null);

  const patch = (key: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const remove = (key: number) => {
    const before = rows;
    setRows((rs) => rs.filter((r) => r.key !== key));
    toast('Row removed', { action: { label: 'Undo', onClick: () => setRows(before) } });
  };
  const add = () =>
    setRows((rs) => {
      const last = rs[rs.length - 1] && parseTime(rs[rs.length - 1]?.time ?? '');
      return [...rs, makeRow(last === null || last === undefined ? undefined : { start: last + 1, title: '' })];
    });
  /** Moves the name, keeping start times in their slots so order stays increasing. */
  const move = (i: number, dir: -1 | 1) =>
    setRows((rs) => {
      const j = i + dir;
      const a = rs[i];
      const b = rs[j];
      if (!a || !b) return rs;
      const next = rs.slice();
      next[i] = { ...a, artist: b.artist, title: b.title };
      next[j] = { ...b, artist: a.artist, title: a.title };
      return next;
    });
  const setNow = (key: number) => {
    const cur = usePlayerStore.getState().current?.track;
    if (!cur || cur.videoId !== mixtape.videoId) return;
    const t = Math.floor((cur.segmentStart ?? 0) + useProgress.getState().position);
    patch(key, { time: formatTime(t) });
  };
  const applyPaste = () => {
    const entries = parseDescription(paste);
    if (!entries.length) {
      toast('No timestamps found in that text');
      return;
    }
    const before = rows;
    setRows(entries.map(makeRow));
    setPaste('');
    toast(`Found ${plural(entries.length, 'track')}`, { action: { label: 'Undo', onClick: () => setRows(before) } });
  };

  const onSave = async () => {
    setSubmitted(true);
    if (!valid) return;
    const entries: MixtapeEntry[] = rows.map((r) => ({
      start: parseTime(r.time) ?? 0,
      artist: r.artist.trim() || null,
      title: r.title.trim(),
    }));
    if (await save(entries)) onClose();
  };
  const onReset = async () => {
    if (await reset()) onClose();
  };

  return (
    <div className="px-4">
      <label className="block pb-1 text-caption font-semibold text-fg-2" htmlFor="mixtape-paste">
        Paste a description
      </label>
      <textarea
        id="mixtape-paste"
        value={paste}
        onChange={(e) => setPaste(e.target.value)}
        rows={3}
        placeholder={'0:00 Intro\n03:45 - Artist - Track\n[1:02:03] Name'}
        className={`${field} w-full resize-none py-2 leading-snug`}
      />
      <Button variant="secondary" size="sm" className="mt-2" onClick={applyPaste} disabled={!paste.trim()}>
        Fill from text
      </Button>

      <ul className="mt-5 flex flex-col gap-3">
        {rows.map((r, i) => {
          const err = errors[i];
          const show = err && (submitted || touched.has(r.key));
          return (
            <li key={r.key} className="rounded-xl bg-surface p-2.5">
              <div className="flex items-center gap-1.5">
                <input
                  aria-label={`Start time, track ${i + 1}`}
                  inputMode="text"
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  value={r.time}
                  onChange={(e) => patch(r.key, { time: e.target.value })}
                  onBlur={() => {
                    patch(r.key, { time: normalizeTime(r.time) });
                    touch(r.key);
                  }}
                  placeholder="0:00"
                  aria-invalid={Boolean(show) || undefined}
                  className={`${field} w-20 shrink-0 px-2 text-center tabular-nums`}
                />
                <input
                  aria-label={`Title, track ${i + 1}`}
                  value={r.title}
                  onChange={(e) => patch(r.key, { title: e.target.value })}
                  onBlur={() => touch(r.key)}
                  placeholder="Title"
                  className={`${field} flex-1`}
                />
              </div>
              <div className="mt-1.5 flex items-center gap-0.5">
                <input aria-label={`Artist, track ${i + 1}`} value={r.artist} onChange={(e) => patch(r.key, { artist: e.target.value })} placeholder="Artist (optional)" className={`${field} flex-1`} />
                <IconButton
                  icon="clock"
                  label="Set to now"
                  iconSize={18}
                  disabled={!playingThis}
                  onClick={() => setNow(r.key)}
                  title={playingThis ? 'Use the current playback position' : 'Play this mixtape to use its position'}
                />
                <IconButton icon="chevron-down" label="Move up" className="rotate-180" iconSize={18} disabled={i === 0} onClick={() => move(i, -1)} />
                <IconButton icon="chevron-down" label="Move down" iconSize={18} disabled={i === rows.length - 1} onClick={() => move(i, 1)} />
                <IconButton icon="close" label="Remove row" iconSize={18} onClick={() => remove(r.key)} />
              </div>
              {show && (
                <p role="alert" className="mt-1.5 px-1 text-caption text-danger">
                  {err}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {submitted && tooFew && (
        <p role="alert" className="mt-2 text-caption text-danger">
          Add at least {MIN_ENTRIES} tracks.
        </p>
      )}
      <Button variant="ghost" icon="plus" className="mt-3" onClick={add}>
        Add track
      </Button>

      <div className="sticky bottom-0 -mx-4 mt-4 flex flex-wrap items-center gap-2 border-t border-line bg-elevated px-4 py-3">
        {mixtape.source === 'manual' && (
          <Button variant="danger" size="sm" onClick={onReset} loading={resetting}>
            Reset to detected
          </Button>
        )}
        <span className="flex-1" />
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={onSave} loading={saving}>
          Save
        </Button>
      </div>
    </div>
  );
}
