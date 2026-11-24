import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { fadeFast, springs } from '../design/motion';
import { Icon } from './Icons';
import { IconButton } from './IconButton';
import type { IconName } from './Icons';
import { Pressable } from './Pressable';
import { Sheet } from './Sheet';
import { cn } from './cn';
import { useModalLayer } from './useModalLayer';

export interface ContextMenuItem {
  label: string;
  icon?: IconName;
  danger?: boolean;
  onSelect: () => void;
}

export interface ContextMenuProps {
  items: ContextMenuItem[];
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  /** Shown at the top of the mobile sheet (artwork, title, artist) so it is clear what the menu acts on. */
  header?: ReactNode;
}

type Open = { x: number; y: number; touch: boolean };

const LONG_PRESS_MS = 420;

/**
 * The long-press opens the sheet while the finger is still down, so the
 * release lands on the freshly opened backdrop or an item: iOS hit-tests its
 * synthesized click at the lift point, and Chrome may dispatch the click to
 * the sheet. Until the user starts a new gesture (pointerdown or key press),
 * swallow every click at the window capture phase so the release that ends
 * the long-press can never close the sheet or select an item.
 */
function swallowReleaseClicks(): () => void {
  const swallow = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const disarm = () => {
    window.removeEventListener('click', swallow, true);
    window.removeEventListener('pointerdown', disarm, true);
    window.removeEventListener('keydown', disarm, true);
  };
  window.addEventListener('click', swallow, true);
  window.addEventListener('pointerdown', disarm, true);
  window.addEventListener('keydown', disarm, true);
  return disarm;
}
const MOVE_TOLERANCE = 8;
const MENU_W = 232;
const ROW_H = 44;

/** Lets a visible button inside the menu's children open it (ContextMenuTrigger). */
const OpenFromContext = createContext<((anchor: HTMLElement) => void) | null>(null);

/**
 * Right-click on desktop opens a popover at the cursor; long-press on touch
 * opens the same actions in a bottom sheet. A ContextMenuTrigger inside the
 * children opens it too: a popover under the button on desktop, the sheet on mobile.
 */
export function ContextMenu({ items, children, className, disabled, header }: ContextMenuProps) {
  const [open, setOpen] = useState<Open | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const start = useRef({ x: 0, y: 0 });
  const justOpened = useRef(false);
  const staleTimer = useRef<number | undefined>(undefined);
  const releaseGuard = useRef<(() => void) | undefined>(undefined);

  const close = useCallback(() => setOpen(null), []);
  const menu = useRef<HTMLDivElement>(null);
  // Popover: focus into the menu, Tab trap, Escape, focus back. No inert: the click-outside layer is a sibling.
  useModalLayer(menu, !!open && !open.touch, close, { inert: false });
  const openFrom = useCallback(
    (anchor: HTMLElement) => {
      if (disabled) return;
      const r = anchor.getBoundingClientRect();
      const desktop = window.matchMedia('(min-width: 1024px)').matches;
      setOpen({ x: r.right - MENU_W, y: r.bottom + 4, touch: !desktop });
    },
    [disabled],
  );
  const cancelPress = () => window.clearTimeout(timer.current);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      window.clearTimeout(staleTimer.current);
      releaseGuard.current?.();
    },
    [],
  );

  useEffect(() => {
    if (!open || open.touch) return;
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open, close]);

  const inside = (e: React.SyntheticEvent) => e.currentTarget.contains(e.target as Node);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!inside(e)) return;
    justOpened.current = false;
    if (disabled || e.pointerType === 'mouse') return;
    start.current = { x: e.clientX, y: e.clientY };
    cancelPress();
    timer.current = window.setTimeout(() => {
      justOpened.current = true;
      releaseGuard.current?.();
      releaseGuard.current = swallowReleaseClicks();
      navigator.vibrate?.(12);
      setOpen({ x: start.current.x, y: start.current.y, touch: true });
    }, LONG_PRESS_MS);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!inside(e)) return;
    if (Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > MOVE_TOLERANCE) cancelPress();
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (!inside(e)) return;
    cancelPress();
    if (justOpened.current) {
      window.clearTimeout(staleTimer.current);
      staleTimer.current = window.setTimeout(() => {
        justOpened.current = false;
      }, 400);
    }
  };

  const menuHeight = items.length * ROW_H + 12;
  const pos = open && {
    left: Math.max(8, Math.min(open.x, window.innerWidth - MENU_W - 8)),
    top: Math.max(8, Math.min(open.y, window.innerHeight - menuHeight - 8)),
  };

  return (
    <div
      className={className}
      style={{ WebkitTouchCallout: 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={(e) => inside(e) && cancelPress()}
      onContextMenu={(e) => {
        if (!inside(e) || disabled) return;
        e.preventDefault();
        if (justOpened.current) return; // long-press already opened the sheet
        setOpen({ x: e.clientX, y: e.clientY, touch: false });
      }}
      onClickCapture={(e) => {
        if (inside(e) && justOpened.current) {
          justOpened.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <OpenFromContext.Provider value={openFrom}>{children}</OpenFromContext.Provider>

      <Sheet open={!!open?.touch} onClose={close}>
        {header && <div className="mx-4 mb-2 border-b border-line pb-3">{header}</div>}
        <MenuItems items={items} onDone={close} />
      </Sheet>

      {createPortal(
        <AnimatePresence>
          {open && !open.touch && pos && (
            <>
              <div
                className="fixed inset-0 z-menu"
                onPointerDown={close}
                onContextMenu={(e) => {
                  e.preventDefault();
                  close();
                }}
              />
              <motion.div
                ref={menu}
                role="menu"
                className="glass-float fixed z-menu origin-top-left rounded-md border p-1.5"
                style={{ left: pos.left, top: pos.top, width: MENU_W }}
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1, transition: springs.snappy }}
                exit={{ opacity: 0, transition: fadeFast }}
              >
                <MenuItems items={items} onDone={close} compact />
              </motion.div>
            </>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
}

/** Visible "more" button (44px target) that opens the enclosing ContextMenu. */
export function ContextMenuTrigger({ label, className }: { label: string; className?: string }) {
  const openFrom = useContext(OpenFromContext);
  return (
    <IconButton
      icon="more"
      label={label}
      aria-haspopup="menu"
      className={cn('shrink-0', className)}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        openFrom?.(e.currentTarget);
      }}
    />
  );
}

function MenuItems({ items, onDone, compact }: { items: ContextMenuItem[]; onDone: () => void; compact?: boolean }) {
  return (
    <div className={cn('flex flex-col', !compact && 'px-2 pb-2')}>
      {items.map((item) => (
        <Pressable
          key={item.label}
          role="menuitem"
          pressScale={0.98}
          onClick={() => {
            onDone();
            item.onSelect();
          }}
          className={cn(
            'flex min-h-11 w-full items-center gap-3 rounded-sm px-3 text-left text-body font-medium transition-colors hover:bg-white/8',
            item.danger ? 'text-danger' : 'text-fg',
          )}
        >
          {item.icon && <Icon name={item.icon} size={20} className={item.danger ? '' : 'text-fg-2'} />}
          {item.label}
        </Pressable>
      ))}
    </div>
  );
}
