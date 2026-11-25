import { menuKeyDown } from './menuKeys';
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
import { swallowReleaseClicks, useHoldDrag } from './useHoldDrag';
import type { Point } from './useHoldDrag';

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
  /**
   * Reorderable rows: a long-press no longer opens the menu straight away. Moving after the hold
   * hands the live event here (start the drag with it); releasing without moving opens the menu.
   */
  onHoldDrag?: (e: PointerEvent) => void;
}

type Open = { x: number; y: number; touch: boolean };

const MENU_W = 232;
const ROW_H = 44;

/** Lets a visible button inside the menu's children open it (ContextMenuTrigger). */
const OpenFromContext = createContext<((anchor: HTMLElement) => void) | null>(null);

/**
 * Right-click on desktop opens a popover at the cursor; long-press on touch
 * opens the same actions in a bottom sheet. A ContextMenuTrigger inside the
 * children opens it too: a popover under the button on desktop, the sheet on mobile.
 */
export function ContextMenu({ items, children, className, disabled, header, onHoldDrag }: ContextMenuProps) {
  const [open, setOpen] = useState<Open | null>(null);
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
  const openSheet = (at: Point) => {
    justOpened.current = true;
    releaseGuard.current?.();
    releaseGuard.current = swallowReleaseClicks();
    setOpen({ x: at.x, y: at.y, touch: true });
  };
  const { ref: holdRef, handlers: hold, isHeld } = useHoldDrag<HTMLDivElement>({
    disabled,
    onDrag: onHoldDrag,
    onHold: onHoldDrag ? undefined : openSheet,
    onHoldRelease: openSheet,
  });

  useEffect(
    () => () => {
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
    hold.onPointerDown(e);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (!inside(e)) return;
    hold.onPointerUp();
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
      ref={holdRef}
      className={className}
      style={onHoldDrag ? { WebkitTouchCallout: 'none', WebkitUserSelect: 'none', userSelect: 'none' } : { WebkitTouchCallout: 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={(e) => inside(e) && hold.onPointerMove(e)}
      onPointerUp={onPointerUp}
      onPointerCancel={(e) => inside(e) && hold.onPointerCancel()}
      onContextMenu={(e) => {
        if (!inside(e) || disabled) return;
        e.preventDefault();
        // The long-press already opened the sheet, or is holding to decide between drag and menu (Android fires this).
        if (justOpened.current || isHeld()) return;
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
        <div role="menu" onKeyDown={menuKeyDown}>
          <MenuItems items={items} onDone={close} />
        </div>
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
                onKeyDown={menuKeyDown}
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
