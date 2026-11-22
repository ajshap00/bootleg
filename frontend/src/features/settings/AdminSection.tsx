import { useState } from 'react';
import { useIsMutating, useMutationState } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { toast } from '../../ui/toast';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icons';
import { Skeleton } from '../../ui/Skeleton';
import { Pressable } from '../../ui/Pressable';
import { fade } from '../../design/motion';
import { useUsers } from '../../api/queries';
import { INSET_DIVIDER, Row, Section } from './Section';
import { YTDLP_KEY, useAddUser, useHealth, useUpdateYtdlp } from './useAdmin';
import type { UpdateYtdlpResult } from './useAdmin';

const USERNAME_RE = /^[A-Za-z0-9_.-]{2,32}$/;
const MIN_PASSWORD = 8;

const inputCls =
  'h-11 w-full rounded-sm bg-surface-high px-3 text-body text-fg outline-none placeholder:text-fg-3 focus-visible:ring-2 focus-visible:ring-accent';

function errText(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong';
}

function UsersList() {
  const users = useUsers();
  return (
    <Section title="Users">
      {users.isPending ? (
        [0, 1, 2].map((i) => (
          <Row key={i} label="">
            <Skeleton className="h-5 w-32 rounded-xs" />
          </Row>
        ))
      ) : users.isError ? (
        <Row label="Could not load users" detail={errText(users.error)}>
          <Button size="sm" onClick={() => void users.refetch()}>
            Retry
          </Button>
        </Row>
      ) : (
        users.data.map((u) => (
          <Row key={u.id} label={u.username}>
            {u.isAdmin && (
              <span className="rounded-full bg-accent-soft px-2.5 py-1 text-caption font-semibold text-accent">
                Admin
              </span>
            )}
          </Row>
        ))
      )}
    </Section>
  );
}

function AddUserForm() {
  const add = useAddUser();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [touched, setTouched] = useState(false);

  const nameErr = !USERNAME_RE.test(username.trim())
    ? '2-32 characters: letters, numbers, dot, dash, underscore.'
    : null;
  const passErr = password.length < MIN_PASSWORD ? `At least ${MIN_PASSWORD} characters.` : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (nameErr || passErr) return;
    const name = username.trim();
    add.mutate(
      { username: name, password },
      {
        onSuccess: () => {
          toast(`Added ${name}`);
          setUsername('');
          setPassword('');
          setTouched(false);
        },
        onError: (err) => toast(`Could not add user: ${errText(err)}`),
      },
    );
  };

  return (
    <Section title="Add user">
      <form onSubmit={submit} noValidate className="flex flex-col gap-3 p-4">
        <div>
          <input
            className={inputCls}
            placeholder="Username"
            aria-label="Username"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            aria-invalid={touched && !!nameErr}
          />
          <p className="mt-1 min-h-4 px-1 text-caption text-danger">{touched && nameErr ? nameErr : ''}</p>
        </div>
        <div>
          <input
            className={inputCls}
            type="password"
            placeholder="Password"
            aria-label="Password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={touched && !!passErr}
          />
          <p className="mt-1 min-h-4 px-1 text-caption text-danger">{touched && passErr ? passErr : ''}</p>
        </div>
        <Button type="submit" variant="accent" icon="plus" loading={add.isPending}>
          Add user
        </Button>
      </form>
    </Section>
  );
}

function YtdlpCard() {
  const health = useHealth(true);
  const update = useUpdateYtdlp();
  const pending = useIsMutating({ mutationKey: YTDLP_KEY }) > 0;
  const lastRun = useMutationState({
    filters: { mutationKey: YTDLP_KEY },
    select: (m) => m.state,
  }).at(-1);
  const result: UpdateYtdlpResult | null =
    !pending && lastRun?.status === 'success' ? (lastRun.data as UpdateYtdlpResult) : null;
  const failed = !pending && lastRun?.status === 'error';
  const [showOutput, setShowOutput] = useState(false);

  const run = () => {
    if (pending) return;
    setShowOutput(false);
    update.mutate(undefined, {
      onSuccess: (r) => {
        toast(r.before === r.after ? 'yt-dlp already up to date' : `yt-dlp updated to ${r.after}`);
      },
    });
  };

  return (
    <Section title="yt-dlp" footer="Updates the extractor on the server. Takes up to a minute.">
      <Row label="Installed version">
        {health.isPending ? (
          <Skeleton className="h-5 w-24 rounded-xs" />
        ) : (
          <span className="tabular-nums text-body text-fg-2">
            {health.data?.ytdlpVersion ?? 'Unknown'}
          </span>
        )}
      </Row>
      <div className={`flex flex-col gap-3 p-4 ${INSET_DIVIDER}`}>
        <Button variant="secondary" loading={pending} disabled={pending} onClick={run}>
          {pending ? 'Updating…' : 'Update yt-dlp'}
        </Button>
        <AnimatePresence initial={false}>
          {failed && (
            <motion.p
              key="err"
              role="alert"
              className="text-caption text-danger"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={fade}
            >
              Update failed: {errText(lastRun?.error)}
            </motion.p>
          )}
          {result && (
            <motion.div
              key="ok"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={fade}
            >
              <p className="text-body text-fg">
                <span className="tabular-nums text-fg-2">{result.before}</span>
                <span aria-hidden="true" className="mx-2 text-fg-3">
                  →
                </span>
                <span className="sr-only"> to </span>
                <span className="tabular-nums font-semibold">{result.after}</span>
              </p>
              {!result.ok && <p className="mt-1 text-caption text-danger">The update reported a problem. See output.</p>}
              <Pressable
                onClick={() => setShowOutput((v) => !v)}
                aria-expanded={showOutput}
                className="mt-2 flex min-h-11 items-center gap-1.5 text-caption font-semibold text-fg-2"
              >
                <span className="inline-block" style={{ transform: `rotate(${showOutput ? 90 : 0}deg)` }}>
                  <Icon name="next" size={14} />
                </span>
                {showOutput ? 'Hide output' : 'Show output'}
              </Pressable>
              {showOutput && (
                <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-surface-high p-3 text-caption text-fg-2">
                  {result.output || '(no output)'}
                </pre>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Section>
  );
}

export function AdminSection() {
  return (
    <>
      <YtdlpCard />
      <UsersList />
      <AddUserForm />
    </>
  );
}
