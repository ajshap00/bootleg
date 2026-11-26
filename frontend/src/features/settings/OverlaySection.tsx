import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { overlaySettingsKey, useOverlaySettings } from '../../api/queries';
import type { OverlaySettings } from '../../api/queries';
import { DEFAULT_OPTIONS, overlayUrl, sourceSize } from '../../overlay/options';
import type { OverlayOptions, OverlayStyle, OverlayTheme } from '../../overlay/options';
import { Button } from '../../ui/Button';
import { Sheet } from '../../ui/Sheet';
import { cn } from '../../ui/cn';
import { toast } from '../../ui/toast';
import { INSET_DIVIDER, Row, Section } from './Section';
import { Toggle } from './Toggle';

/** The streaming PC is the server PC: this address works in OBS / Streamlabs there. */
const LOCAL_ORIGIN = 'http://127.0.0.1:8000';

const STYLES: { id: OverlayStyle; label: string }[] = [
  { id: 'card', label: 'Card' },
  { id: 'compact', label: 'Compact' },
  { id: 'minimal', label: 'Minimal' },
];
const THEMES: { id: OverlayTheme; label: string }[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'glass', label: 'Glass' },
];

function Chips<T extends string>({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className={cn('px-4 py-3', INSET_DIVIDER)}>
      <div className="pb-2 text-body text-fg">{label}</div>
      <div role="group" aria-label={label} className="flex flex-wrap gap-2">
        {items.map(({ id, label: text }) => {
          const on = id === value;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(id)}
              className={cn(
                'min-h-11 shrink-0 whitespace-nowrap rounded-full px-4 text-caption font-semibold',
                'motion-safe:transition-colors motion-safe:duration-150',
                on ? 'bg-fg text-bg' : 'bg-surface-high text-fg-2 hover:bg-surface-hover hover:text-fg',
              )}
            >
              {text}
            </button>
          );
        })}
      </div>
    </div>
  );
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast('Link copied');
  } catch {
    toast('Could not copy the link');
  }
}

function UrlRow({ label, url }: { label: string; url: string }) {
  return (
    <div className={cn('px-4 py-3', INSET_DIVIDER)}>
      <div className="pb-1 text-caption text-fg-3">{label}</div>
      <div className="flex items-center gap-3">
        <code className="min-w-0 flex-1 truncate rounded-sm bg-surface-high px-3 py-2.5 text-caption text-fg-2" title={url}>
          {url}
        </code>
        <Button size="sm" icon="link" onClick={() => void copy(url)}>
          Copy
        </Button>
      </div>
    </div>
  );
}

/** Settings: a "Now playing" overlay link for OBS / Streamlabs / StreamElements. */
export function OverlaySection() {
  const settings = useOverlaySettings();
  const client = useQueryClient();
  const [opts, setOpts] = useState<Omit<OverlayOptions, 'token'>>(DEFAULT_OPTIONS);
  const [confirm, setConfirm] = useState(false);
  const regenerate = useMutation({
    mutationFn: () => api.post<OverlaySettings>('/api/overlay/token'),
    onSuccess: (data) => {
      client.setQueryData(overlaySettingsKey, data);
      setConfirm(false);
      toast('New link made. Paste it into your streaming app again.');
    },
    onError: () => toast('Could not make a new link'),
  });

  const token = settings.data?.token;
  const set = <K extends keyof typeof opts>(k: K, v: (typeof opts)[K]) => setOpts((o) => ({ ...o, [k]: v }));
  const full: OverlayOptions | null = token ? { ...opts, token } : null;
  const size = sourceSize(opts);
  const here = typeof window !== 'undefined' ? window.location.origin : LOCAL_ORIGIN;

  return (
    <Section title="Stream overlay">
      <p className="px-4 py-3 text-caption text-fg-2">
        Show the song you are playing on your stream. Copy the link below into Streamlabs, OBS or StreamElements.
        Anyone with the link can see what you are playing, nothing else.
      </p>

      <Chips label="Style" items={STYLES} value={opts.style} onChange={(v) => set('style', v)} />
      <Chips label="Theme" items={THEMES} value={opts.theme} onChange={(v) => set('theme', v)} />
      <Row label="Progress bar">
        <Toggle label="Progress bar" checked={opts.progress} onChange={(v) => set('progress', v)} />
      </Row>
      <Row label="Hide when paused" detail="Otherwise it hides after 5 minutes paused.">
        <Toggle label="Hide when paused" checked={opts.hidePaused} onChange={(v) => set('hidePaused', v)} />
      </Row>

      {full && (
        <div className={cn('px-4 py-3', INSET_DIVIDER)}>
          <div className="pb-2 text-body text-fg">Preview</div>
          <div className="overflow-x-auto rounded-md bg-bg p-3">
            <iframe
              title="Stream overlay preview"
              src={overlayUrl('', full)}
              width={size.width}
              height={size.height}
              className="block border-0 bg-transparent"
              style={{ colorScheme: 'dark' }}
            />
          </div>
          <p className="pt-2 text-caption text-fg-3">Play a song to see it here.</p>
        </div>
      )}

      {full ? (
        <>
          <UrlRow label="Link for the streaming PC (this computer runs BOOTLEG)" url={overlayUrl(LOCAL_ORIGIN, full)} />
          {here !== LOCAL_ORIGIN && <UrlRow label="Link from this address" url={overlayUrl(here, full)} />}
          <Row label="Browser source size" detail={`Width ${size.width}, height ${size.height}`} />
          <div className={cn('p-4', INSET_DIVIDER)}>
            <Button variant="ghost" className="w-full" onClick={() => setConfirm(true)}>
              Make a new link
            </Button>
          </div>
        </>
      ) : (
        <p className={cn('px-4 py-3 text-caption text-fg-3', INSET_DIVIDER)}>
          {settings.isError ? 'Could not load the overlay link.' : 'Loading the overlay link…'}
        </p>
      )}

      <div className={cn('flex flex-col gap-2 px-4 py-3 text-caption text-fg-2', INSET_DIVIDER)}>
        <p>
          <span className="font-semibold text-fg">Streamlabs or OBS:</span> add a source, pick Browser Source, paste
          the link, and set the width and height above.
        </p>
        <p>
          <span className="font-semibold text-fg">StreamElements:</span> you do not need a custom widget. Add the link as
          a Browser Source in OBS or Streamlabs, or add a Media / Website element to your StreamElements overlay with the
          link.
        </p>
      </div>

      <Sheet open={confirm} onClose={() => setConfirm(false)} title="Make a new overlay link?">
        <div className="flex flex-col gap-3 px-5 pb-2">
          <p className="text-body text-fg-2">
            The current link stops working at once. Paste the new link into your streaming app.
          </p>
          <Button variant="danger" className="w-full" loading={regenerate.isPending} onClick={() => regenerate.mutate()}>
            Make a new link
          </Button>
        </div>
      </Sheet>
    </Section>
  );
}
