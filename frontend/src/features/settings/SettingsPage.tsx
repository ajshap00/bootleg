import { motion } from 'motion/react';
import { fade } from '../../design/motion';
import { crossfadeAvailable } from '../../player/engine';
import { SleepTimerPicker } from '../../player/SleepTimerControls';
import { usePlayerStore } from '../../player/store';
import { Button } from '../../ui/Button';
import { useLogout, useMe } from '../auth';
import pkg from '../../../package.json';
import { AdminSection } from './AdminSection';
import { Row, Section } from './Section';
import { Slider } from './Slider';
import { Toggle } from './Toggle';

export function SettingsPage() {
  const me = useMe();
  const logout = useLogout();
  const autoplay = usePlayerStore((s) => s.autoplay);
  const setAutoplay = usePlayerStore((s) => s.setAutoplay);
  const crossfade = usePlayerStore((s) => s.crossfadeSeconds);
  const setCrossfade = usePlayerStore((s) => s.setCrossfade);
  const canCrossfade = crossfadeAvailable();
  const user = me.data;

  return (
    <motion.div
      className="mx-auto w-full max-w-2xl px-4 pb-10 pt-6 lg:px-8 lg:pt-10"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={fade}
    >
      <h1 className="mb-6 px-4 text-title font-bold text-fg">Settings</h1>

      <Section title="Account">
        <Row label="Signed in as">
          <span className="truncate text-body text-fg-2">{user?.username ?? ' '}</span>
        </Row>
        <div className="border-t border-border p-4">
          <Button variant="danger" className="w-full" loading={logout.isPending} onClick={() => logout.mutate()}>
            Sign out
          </Button>
        </div>
      </Section>

      <Section title="Playback">
        <Row label="Autoplay related songs" detail="Keep playing similar music when the queue ends.">
          <Toggle label="Autoplay related songs" checked={autoplay} onChange={setAutoplay} />
        </Row>
        <div className="border-t border-border px-4 py-2">
          <div className="flex min-h-11 items-center justify-between gap-4">
            <span className="text-body text-fg">Crossfade</span>
            <span className="tabular-nums text-body text-fg-2">
              {canCrossfade ? (crossfade === 0 ? 'Off' : `${crossfade} s`) : 'Off'}
            </span>
          </div>
          <Slider
            label="Crossfade"
            min={0}
            max={12}
            step={1}
            value={canCrossfade ? crossfade : 0}
            valueText={crossfade === 0 ? 'Off' : `${crossfade} seconds`}
            onChange={setCrossfade}
            disabled={!canCrossfade}
          />
          {!canCrossfade && <p className="pb-2 text-caption text-fg-3">Not available on iPhone</p>}
        </div>
        <div className="border-t border-border pt-3">
          <div className="px-4 pb-2 text-body text-fg">Sleep timer</div>
          <SleepTimerPicker />
        </div>
      </Section>

      {user?.isAdmin && <AdminSection />}

      <Section title="About">
        <Row label="Bootleg">
          <span className="tabular-nums text-body text-fg-2">v{pkg.version}</span>
        </Row>
        <p className="border-t border-border px-4 py-3 text-caption text-fg-3">
          {user?.isAdmin
            ? 'If songs stop playing, update yt-dlp above.'
            : 'If songs stop playing, ask the admin to update yt-dlp.'}
        </p>
      </Section>
    </motion.div>
  );
}
