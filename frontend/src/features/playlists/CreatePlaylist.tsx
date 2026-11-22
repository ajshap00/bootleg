import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useCreatePlaylist } from '../../api/mutations';
import { IconButton } from '../../ui/IconButton';
import { Modal } from './Modal';
import { NameForm } from './NameForm';

export interface CreatePlaylistDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Name field in a sheet (mobile) or dialog (desktop). Closes at once, then opens the new playlist. */
export function CreatePlaylistDialog({ open, onClose }: CreatePlaylistDialogProps) {
  const navigate = useNavigate();
  const { mutateAsync } = useCreatePlaylist();

  const create = (name: string) => {
    onClose();
    // Navigation needs the server id; the optimistic row is already in the list. Errors toast in the hook.
    mutateAsync({ name }).then(
      (playlist) => void navigate(`/playlist/${playlist.id}`),
      () => undefined,
    );
  };

  return (
    <Modal open={open} onClose={onClose} title="New playlist">
      <NameForm submitLabel="Create" onSubmit={create} onCancel={onClose} />
    </Modal>
  );
}

export interface CreatePlaylistButtonProps {
  className?: string;
  label?: string;
}

/** "+" button that opens the create dialog. */
export function CreatePlaylistButton({ className, label = 'New playlist' }: CreatePlaylistButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton icon="plus" label={label} iconSize={20} className={className} onClick={() => setOpen(true)} />
      <CreatePlaylistDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}
