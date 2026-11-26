import { motion } from 'motion/react';
import { fade } from '../../design/motion';
import { crossfadeAvailable } from '../../player/engine';
import { isIOS, useEq } from '../../player/eq';
import { SleepTimerPicker } from '../../player/SleepTimerControls';
import { usePlayerStore } from '../../player/store';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icons';
import { PressableLink } from '../../ui/Pressable';
import { useLogout, useMe } from '../auth';
import { PageHeader } from '../../ui/PageHeader';
import pkg from '../../../package.json';
import { AdminSection } from './AdminSection';
import { EqualizerSection } from './EqualizerSection';
import { OverlaySection } from './OverlaySection';
import { INSET_DIVIDER, Row, Section } from './Section';
import { Slider } from './Slider';
import { Toggle } from './Toggle';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

/** Why crossfade is off: iOS Safari cannot run two audio elements, and installed apps share that limit. */
function crossfadeNote(): string {
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) return /iPad/.test(ua) ? 'Not available on iPad' : 'Not available on iPhone';
  return 'Not available in the installed app';
}

function LinkRow({ to, label }: { to: string; label: string }) {
  return (
    <PressableLink
      to={to}
      pressScale={0.99}
      className={`flex min-h-14 items-center justify-between gap-4 px-4 text-body text-fg not-first:relative not-first:before:pointer-events-none not-first:before:absolute not-first:before:inset-x-4 not-first:before:top-0 not-first:before:border-t not-first:before:border-line`}
    >
      {label}
      <Icon name="chevron-left" size={18} className="rotate-180 text-fg-3" />
    </PressableLink>
  );
}

export function SettingsPage() {
  useDocumentTitle('Settings');
  const me = useMe();
  const logout = useLogout();
  const autoplay = usePlayerStore((s) => s.autoplay);
  const setAutoplay = usePlayerStore((s) => s.setAutoplay);
  const crossfade = usePlayerStore((s) => s.crossfadeSeconds);
  const setCrossfade = usePlayerStore((s) => s.setCrossfade);
  const canCrossfade = crossfadeAvailable();
  const leveling = usePlayerStore((s) => s.leveling);
  const setLeveling = usePlayerStore((s) => s.setLeveling);
  const eqOn = useEq((s) => s.enabled);
  // iOS ignores element volume: leveling needs the Web Audio graph, which only the experimental EQ starts there.
  const levelingDetail = !leveling
    ? 'Evens out loudness between songs.'
    : isIOS() && !eqOn
      ? 'Not working on iPhone yet: also turn on Equalizer (Experimental) below. That can stop playback in the background.'
      : eqOn
        ? 'On: turns loud songs down and lifts quiet ones.'
        : 'On: turns loud songs down. To also lift quiet songs, turn on the Equalizer below (Flat is fine).';
  const user = me.data;

  return (
    <motion.div
      className="mx-auto w-full max-w-2xl px-4 pb-10 pt-[calc(var(--safe-top)+8px)] lg:px-8 lg:pt-10"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={fade}
    >
      <PageHeader title="Settings" />

      <Section title="Account">
        <Row label="Signed in as">
          <span className="truncate text-body text-fg-2">{user?.username ?? ' '}</span>
        </Row>
        <div className={`p-4 ${INSET_DIVIDER}`}>
          <Button variant="danger" className="w-full" loading={logout.isPending} onClick={() => logout.mutate()}>
            Sign out
          </Button>
        </div>
      </Section>

      <Section title="Playback">
        <Row label="Autoplay related songs" detail="Keep playing similar music when the queue ends.">
          <Toggle label="Autoplay related songs" checked={autoplay} onChange={setAutoplay} />
        </Row>
        <Row label="Volume leveling" detail={levelingDetail}>
          <Toggle label="Volume leveling" checked={leveling} onChange={setLeveling} />
        </Row>
        <div className={`px-4 py-2 ${INSET_DIVIDER}`}>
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
          {!canCrossfade && <p className="pb-2 text-caption text-fg-3">{crossfadeNote()}</p>}
        </div>
        <div className={`pt-3 ${INSET_DIVIDER}`}>
          <div className="px-4 pb-2 text-body text-fg">Sleep timer</div>
          <SleepTimerPicker />
        </div>
      </Section>

      <EqualizerSection />

      <OverlaySection />

      {user?.isAdmin && <AdminSection />}

      <Section title="More">
        <LinkRow to="/stats" label="Listening stats" />
        <LinkRow to="/import" label="Import music" />
        <LinkRow to="/shares" label="Shared with you" />
      </Section>

      <Section title="About">
        <Row label="BOOTLEG">
          <span className="tabular-nums text-body text-fg-2">v{pkg.version}</span>
        </Row>
        <p className={`px-4 py-3 text-caption text-fg-3 ${INSET_DIVIDER}`}>
          {user?.isAdmin
            ? 'If songs stop playing, update yt-dlp above.'
            : 'If songs stop playing, ask the admin to update yt-dlp.'}
        </p>
      </Section>
    </motion.div>
  );
}
