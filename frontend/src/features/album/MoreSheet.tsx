import { menuKeyDown } from '../../ui/menuKeys';
import { useNavigate } from 'react-router';
import type { AlbumPage } from '../../api/types';
import { queueActions } from '../../player/connect';
import { Icon } from '../../ui/Icons';
import type { IconName } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Sheet } from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { albumArtStore } from '../tracks/editDetails';
import type { ActionItem } from '../playlists/ActionMenu';
import { cn } from '../../ui/cn';

interface Item {
  label: string;
  icon: IconName;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}

/** `extra`: more actions appended at the end, e.g. the page's download controls. */
export function MoreSheet({ page, open, onClose, extra = [] }: { page: AlbumPage; open: boolean; onClose: () => void; extra?: ActionItem[] }) {
  const navigate = useNavigate();
  const items: Item[] = [
    {
      label: 'Play next',
      icon: 'next',
      run: () => {
        queueActions.playNext(page.tracks.slice());
        toast('Playing next');
      },
    },
    {
      label: 'Add to queue',
      icon: 'queue',
      run: () => {
        queueActions.add(page.tracks.slice());
        toast('Added to queue');
      },
    },
  ];
  if (page.artistId) {
    items.push({ label: 'Go to artist', icon: 'library', run: () => void navigate(`/artist/${page.artistId}`) });
  }
  if (page.kind !== 'playlist') {
    items.push({ label: 'Edit album artwork', icon: 'edit', run: () => albumArtStore.getState().open(page) });
  }
  for (const e of extra) items.push({ label: e.label, icon: e.icon, danger: e.danger, disabled: e.disabled, run: e.onSelect });
  return (
    <Sheet open={open} onClose={onClose} title={page.title}>
      <ul role="menu" onKeyDown={menuKeyDown} className="px-2 pb-4">
        {items.map((it) => (
          <li key={it.label} role="none">
            {it.disabled ? (
              <div role="menuitem" aria-disabled="true" className="flex min-h-12 w-full items-center gap-4 px-4 text-body text-fg-2">
                <Icon name={it.icon} size={20} />
                {it.label}
              </div>
            ) : (
            <Pressable
              role="menuitem"
              pressScale={0.98}
              onClick={() => {
                it.run();
                onClose();
              }}
              className={cn(
                'flex min-h-12 w-full items-center gap-4 rounded-md px-4 text-left text-body font-medium hover:bg-white/5',
                it.danger ? 'text-danger' : 'text-fg',
              )}
            >
              <Icon name={it.icon} size={20} />
              {it.label}
            </Pressable>
            )}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
