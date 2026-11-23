import { useState } from 'react';
import { Icon } from '../ui/Icons';
import { Pressable } from '../ui/Pressable';
import { Sheet } from '../ui/Sheet';
import { cn } from '../ui/cn';
import { listenHere, transferTo, useConnect, usePassive, usePassiveDeviceName } from './connect';
import { usePlayerStore } from './store';

function DeviceRow({
  id,
  name,
  detail,
  current,
  onSelect,
  disabled,
}: {
  id: string;
  name: string;
  detail: string;
  current: boolean;
  onSelect: () => void;
  disabled?: boolean;
}) {
  return (
    <li>
      <Pressable
        pressScale={0.98}
        data-device-id={id}
        aria-current={current || undefined}
        disabled={disabled}
        onClick={onSelect}
        className="flex min-h-14 w-full items-center gap-4 rounded-md px-4 text-left hover:bg-white/5"
      >
        <Icon name={current ? 'volume' : 'devices'} size={22} className={current ? 'text-accent' : 'text-fg-2'} />
        <span className="flex min-w-0 flex-col">
          <span className={cn('truncate text-body font-semibold', current ? 'text-accent' : 'text-fg')}>{name}</span>
          <span className="truncate text-caption text-fg-2">{detail}</span>
        </span>
      </Pressable>
    </li>
  );
}

/** Device picker: lists this device and the user's other online devices; choosing one moves playback there. */
function DevicePicker({ onClose }: { onClose: () => void }) {
  const me = useConnect((c) => c.deviceId);
  const myName = useConnect((c) => c.deviceName);
  const devices = useConnect((c) => c.devices);
  const activeId = useConnect((c) => c.remote?.activeDeviceId ?? null);
  const remoteTrack = useConnect((c) => c.remote?.track ?? null);
  const localPlaying = usePlayerStore((s) => s.playing);
  const hasLocal = usePlayerStore((s) => !!s.current);
  const hereCurrent = localPlaying || (activeId === me && !!remoteTrack);
  const others = devices.filter((d) => d.online && d.id !== me);

  const choose = (fn: () => void) => {
    fn(); // first, inside the tap: iOS starts audio only in a gesture
    onClose();
  };

  return (
    <ul className="px-2 pb-4">
      <DeviceRow
        id={me}
        name={`This device (${myName})`}
        detail={hereCurrent ? 'Playing here' : remoteTrack ? 'Listen on this device' : 'Nothing playing'}
        current={hereCurrent}
        disabled={!hereCurrent && !remoteTrack}
        onSelect={() => choose(() => !hereCurrent && listenHere())}
      />
      {others.map((d) => (
        <DeviceRow
          key={d.id}
          id={d.id}
          name={d.name}
          detail={d.id === activeId ? 'Playing' : 'Play here'}
          current={d.id === activeId && !localPlaying}
          disabled={!remoteTrack && !hasLocal}
          onSelect={() => choose(() => d.id !== activeId && transferTo(d.id))}
        />
      ))}
      {others.length === 0 && <li className="px-4 py-3 text-caption text-fg-2">Open Bootleg on another device to play there.</li>}
    </ul>
  );
}

/** Devices button for Now Playing and the desktop bar. Accent while another device plays. */
export function DevicesButton({ iconSize = 22, className }: { iconSize?: number; className?: string }) {
  const [open, setOpen] = useState(false);
  const passive = usePassive();
  return (
    <>
      <Pressable
        aria-label="Devices"
        aria-haspopup="dialog"
        pressScale={0.88}
        onClick={() => setOpen(true)}
        className={cn(
          'inline-flex min-h-11 min-w-11 items-center justify-center rounded-full transition-colors duration-150',
          passive ? 'text-accent' : 'text-fg-2 hover:text-fg',
          className,
        )}
      >
        <Icon name="devices" size={iconSize} />
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)} title="Play on">
        <DevicePicker onClose={() => setOpen(false)} />
      </Sheet>
    </>
  );
}

/**
 * "Playing on <device>" while passive, or a "Tap to play here" button when a takeover could not
 * start audio without a gesture. Renders nothing otherwise.
 */
export function ConnectStatus({ className, interactive = true }: { className?: string; interactive?: boolean }) {
  const device = usePassiveDeviceName();
  const tapToPlay = useConnect((c) => c.tapToPlay);
  if (device) {
    return (
      <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-caption font-semibold text-accent', className)} data-connect-status="passive">
        <Icon name="devices" size={14} className="shrink-0" />
        <span className="truncate">Playing on {device}</span>
      </span>
    );
  }
  if (!tapToPlay) return null;
  if (!interactive) {
    return (
      <span className={cn('inline-flex items-center gap-1.5 text-caption font-semibold text-accent', className)} data-connect-status="tap">
        <Icon name="play" size={12} className="shrink-0" />
        Tap to play here
      </span>
    );
  }
  return (
    <Pressable
      pressScale={0.95}
      data-connect-status="tap"
      onClick={() => usePlayerStore.getState().resume()}
      className={cn('inline-flex min-h-9 items-center gap-1.5 rounded-full bg-accent px-3 text-caption font-bold text-on-accent', className)}
    >
      <Icon name="play" size={14} />
      Tap to play here
    </Pressable>
  );
}
