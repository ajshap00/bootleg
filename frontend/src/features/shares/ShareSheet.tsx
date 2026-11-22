import { useState } from 'react';
import { useMe } from '../auth/useMe';
import { useUsers } from '../../api/queries';
import { Artwork } from '../../ui/Artwork';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icons';
import { Pressable } from '../../ui/Pressable';
import { Skeleton } from '../../ui/Skeleton';
import { toast } from '../../ui/toast';
import { cn } from '../../ui/cn';
import { Modal } from '../playlists/Modal';
import { useSendShare } from './api';
import { useShareStore } from './shareStore';
import type { SharePayload } from './shareStore';

/** Mount once in the shell. Opens when `shareStore.getState().open(...)` is called. */
export function ShareHost() {
  const payload = useShareStore((s) => s.payload);
  const close = useShareStore((s) => s.close);
  // Keep the last payload while the exit animation plays.
  const [last, setLast] = useState<SharePayload | null>(null);
  if (payload && payload !== last) setLast(payload);
  return (
    <Modal open={!!payload} onClose={close} title="Share">
      {last && <ShareBody key={payloadKey(last)} payload={last} close={close} />}
    </Modal>
  );
}

function payloadKey(p: SharePayload): string {
  return p.kind === 'track' ? `t:${p.track.id}` : `p:${p.playlist.id}`;
}

function ShareBody({ payload, close }: { payload: SharePayload; close: () => void }) {
  const me = useMe();
  const users = useUsers();
  const send = useSendShare();
  const [toId, setToId] = useState<number | null>(null);
  const [message, setMessage] = useState('');

  const others = (users.data ?? []).filter((u) => u.id !== me.data?.id);
  const title = payload.kind === 'track' ? payload.track.title : payload.playlist.name;
  const subtitle = payload.kind === 'track' ? payload.track.artist : 'Playlist';

  const submit = () => {
    if (toId === null) return;
    const to = others.find((u) => u.id === toId);
    const text = message.trim() || undefined;
    send.mutate(
      payload.kind === 'track'
        ? { toUserId: toId, kind: 'track', track: payload.track, message: text }
        : { toUserId: toId, kind: 'playlist', playlistId: payload.playlist.id, message: text },
      {
        onSuccess: () => {
          close();
          toast(`Sent to ${to?.username ?? 'friend'}`);
        },
      },
    );
  };

  return (
    <form
      className="flex flex-col gap-4 px-5 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex items-center gap-3">
        {payload.kind === 'track' ? (
          <Artwork src={payload.track.artworkUrl} shape="sm" size={48} />
        ) : (
          <span className="flex size-12 shrink-0 items-center justify-center rounded-sm bg-surface-high text-fg-2">
            <Icon name="library" size={22} />
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate text-body font-semibold text-fg">{title}</p>
          <p className="truncate text-caption text-fg-2">{subtitle}</p>
        </div>
      </div>

      <div className="flex flex-col gap-1" role="radiogroup" aria-label="Send to">
        {users.isPending && <Skeleton className="h-12 w-full rounded-md" />}
        {users.isError && <p className="py-2 text-caption text-fg-2">Could not load people. Close and try again.</p>}
        {users.data && others.length === 0 && (
          <p className="py-2 text-caption text-fg-2">No one else is on this server yet.</p>
        )}
        {others.map((u) => {
          const on = u.id === toId;
          return (
            <Pressable
              key={u.id}
              role="radio"
              aria-checked={on}
              pressScale={0.98}
              onClick={() => setToId(u.id)}
              className={cn(
                'flex min-h-12 w-full items-center gap-3 rounded-md px-3 text-left transition-colors',
                on ? 'bg-accent-soft' : 'hover:bg-white/5',
              )}
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-high text-caption font-bold text-fg uppercase">
                {u.username.slice(0, 1)}
              </span>
              <span className="min-w-0 flex-1 truncate text-body font-semibold text-fg">{u.username}</span>
              {on && <Icon name="check" size={18} className="text-accent" />}
            </Pressable>
          );
        })}
      </div>

      <input
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        maxLength={200}
        placeholder="Add a message (optional)"
        aria-label="Message"
        enterKeyHint="send"
        autoComplete="off"
        className="min-h-12 w-full rounded-md border border-line bg-surface-high px-4 text-[16px] text-fg outline-none placeholder:text-fg-3 focus:border-accent"
      />

      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" variant="accent" icon="share" disabled={toId === null} loading={send.isPending}>
          Send
        </Button>
      </div>
    </form>
  );
}
