import { motion } from 'motion/react';
import { springs, useSpring } from '../../design/motion';
import { cn } from '../../ui/cn';

export interface ToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}

const TRAVEL = 20;

/** iOS-style switch. Knob moves by transform; the accent fill fades by opacity. */
export function Toggle({ checked, onChange, label, disabled }: ToggleProps) {
  const spring = useSpring(springs.snappy);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative -m-1.5 flex h-11 w-[62px] shrink-0 items-center justify-center rounded-full',
        'disabled:opacity-40',
      )}
    >
      <span className="relative block h-[31px] w-[51px] overflow-hidden rounded-full bg-surface-hover">
        <motion.span
          aria-hidden="true"
          className="absolute inset-0 bg-accent"
          initial={false}
          animate={{ opacity: checked ? 1 : 0 }}
          transition={spring}
        />
        <motion.span
          aria-hidden="true"
          className="absolute left-0.5 top-0.5 block size-[27px] rounded-full bg-white shadow-[0_2px_6px_rgb(0_0_0/0.4)]"
          initial={false}
          animate={{ x: checked ? TRAVEL : 0 }}
          whileTap={disabled ? undefined : { scaleX: 1.15 }}
          transition={spring}
        />
      </span>
    </button>
  );
}
