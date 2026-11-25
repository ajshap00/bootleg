import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { fadeFast, springs } from '../../design/motion';
import { useIsDesktop } from '../../layout/useMediaQuery';
import { Icon } from '../../ui/Icons';
import type { IconName } from '../../ui/Icons';
import { IconButton } from '../../ui/IconButton';
import { Pressable } from '../../ui/Pressable';
import { Sheet } from '../../ui/Sheet';
import { menuKeyDown } from '../../ui/menuKeys';
import { cn } from '../../ui/cn';
import { useModalLayer } from '../../ui/useModalLayer';

export interface ActionItem {
  label: string;
  icon: IconName;
  danger?: boolean;
  /** Shown as plain status text (e.g. download progress), not tappable. */
  disabled?: boolean;
  onSelect: () => void;
}

const MENU_W = 232;
const ROW_H = 44;

/** "More" button: bottom sheet on mobile, anchored popover on desktop. */
export function ActionMenu({ items, title }: { items: ActionItem[]; title: string }) {
  const desktop = useIsDesktop();
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [sheet, setSheet] = useState(false);
  const btn = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setPos(null);
    setSheet(false);
  }, []);

  const menu = useRef<HTMLDivElement>(null);
  // Popover: focus into the menu, Tab trap, Escape, focus back. No inert: the click-outside layer is a sibling.
  useModalLayer(menu, !!pos, close, { inert: false });

  useEffect(() => {
    if (!pos) return;
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [pos, close]);

  const openMenu = () => {
    if (!desktop) return setSheet(true);
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const h = items.length * ROW_H + 12;
    setPos({
      left: Math.max(8, Math.min(r.right - MENU_W, window.innerWidth - MENU_W - 8)),
      top: Math.max(8, Math.min(r.bottom + 6, window.innerHeight - h - 8)),
    });
  };

  const list = (compact: boolean) => (
    <div className={cn('flex flex-col', compact ? '' : 'px-2 pb-2')} role="menu" onKeyDown={menuKeyDown}>
      {items.map((item) =>
        item.disabled ? (
          <div key={item.label} role="menuitem" aria-disabled="true" className="flex min-h-11 w-full items-center gap-3 px-3 text-body text-fg-2">
            <Icon name={item.icon} size={20} />
            {item.label}
          </div>
        ) : (
        <Pressable
          key={item.label}
          role="menuitem"
          pressScale={0.98}
          onClick={() => {
            close();
            item.onSelect();
          }}
          className={cn(
            'flex min-h-11 w-full items-center gap-3 rounded-sm px-3 text-left text-body font-medium transition-colors hover:bg-white/8',
            item.danger ? 'text-danger' : 'text-fg',
          )}
        >
          <Icon name={item.icon} size={20} className={item.danger ? '' : 'text-fg-2'} />
          {item.label}
        </Pressable>
        ),
      )}
    </div>
  );

  return (
    <div ref={btn} className="inline-flex">
      <IconButton icon="more" label="More" variant="filled" className="size-12" onClick={openMenu} />
      <Sheet open={sheet} onClose={close} title={title}>
        {list(false)}
      </Sheet>
      {createPortal(
        <AnimatePresence>
          {pos && (
            <>
              <div className="fixed inset-0 z-menu" onPointerDown={close} />
              <motion.div
                ref={menu}
                className="fixed z-menu origin-top-right rounded-md border border-line-strong bg-surface-high p-1.5 shadow-[0_16px_48px_rgb(0_0_0/0.55)]"
                style={{ left: pos.left, top: pos.top, width: MENU_W }}
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1, transition: springs.snappy }}
                exit={{ opacity: 0, transition: fadeFast }}
              >
                {list(true)}
              </motion.div>
            </>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
}
