import { useNavigate } from 'react-router';
import type { AlbumPage } from '../../api/types';
import { queueActions } from '../../player/connect';
import { Icon } from '../../ui/Icons';
import type { IconName } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Sheet } from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { albumArtStore } from '../tracks/editDetails';

interface Item {
  label: string;
  icon: IconName;
  run: () => void;
}

export function MoreSheet({ page, open, onClose }: { page: AlbumPage; open: boolean; onClose: () => void }) {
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
  return (
    <Sheet open={open} onClose={onClose} title={page.title}>
      <ul className="px-2 pb-4">
        {items.map((it) => (
          <li key={it.label}>
            <Pressable
              pressScale={0.98}
              onClick={() => {
                it.run();
                onClose();
              }}
              className="flex min-h-12 w-full items-center gap-4 rounded-md px-4 text-left text-body font-medium text-fg hover:bg-white/5"
            >
              <Icon name={it.icon} size={20} />
              {it.label}
            </Pressable>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
