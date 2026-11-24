import { useState } from 'react';
import type { FormEvent } from 'react';
import { motion } from 'motion/react';
import { Navigate } from 'react-router';
import { fade, springs, useIsReducedMotion } from '../../design/motion';
import { isApiError } from '../../api/client';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { LogoMark, Wordmark } from '../../ui/Logo';
import { useLogin } from './useAuthMutations';
import { useMe } from './useMe';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

const SHAKE_X = [0, -10, 9, -6, 4, 0];

const fieldClass =
  'min-h-12 w-full rounded-2xl border border-line bg-surface px-4 text-body text-fg placeholder:text-fg-3 outline-none transition-colors duration-150 focus:border-accent';

export function LoginPage() {
  useDocumentTitle('Sign in');
  const { data: me, isFetching } = useMe({ refetchOnMount: 'always' });
  const login = useLogin();
  const reduce = useIsReducedMotion();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [shakes, setShakes] = useState(0);

  // Ignore a possibly stale cached user until the mount refetch settles (avoids 401 redirect loops).
  if (me && !isFetching && !login.isSuccess) return <Navigate to="/" replace />;

  const errorText = login.isError
    ? isApiError(login.error) && login.error.status === 401
      ? 'Wrong username or password.'
      : login.error.message
    : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (login.isPending) return;
    const form = new FormData(e.currentTarget as HTMLFormElement);
    const user = String(form.get('username') ?? '').trim();
    const pass = String(form.get('password') ?? '');
    if (!user || !pass) return;
    login.mutate(
      { username: user, password: pass },
      { onError: () => setShakes((n) => n + 1) },
    );
  };

  return (
    <main
      className="flex min-h-dvh items-center justify-center bg-bg px-6"
      style={{
        paddingTop: 'var(--safe-top)',
        paddingBottom: 'var(--safe-bottom)',
        paddingLeft: 'max(1.5rem, var(--safe-left))',
        paddingRight: 'max(1.5rem, var(--safe-right))',
      }}
    >
      <motion.div
        className="w-full max-w-sm"
        initial={reduce ? { opacity: 0 } : { opacity: 0, y: 12 }}
        animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
        transition={reduce ? fade : springs.smooth}
      >
        <div className="mb-6 flex justify-center">
          <LogoMark size={72} />
        </div>
        <h1 className="mb-3 flex justify-center text-fg">
          <Wordmark height={26} />
        </h1>
        <p className="mb-9 text-center text-body text-fg-2">Sign in to your library</p>

        <motion.form
          key={shakes}
          onSubmit={submit}
          className="flex flex-col gap-3"
          animate={shakes > 0 && !reduce ? { x: SHAKE_X } : undefined}
          transition={{ duration: 0.42, ease: 'easeOut' }}
        >
          <label className="sr-only" htmlFor="login-username">Username</label>
          <input
            id="login-username"
            name="username"
            type="text"
            autoFocus
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            placeholder="Username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            aria-invalid={errorText ? true : undefined}
            className={cn(fieldClass, errorText && 'border-danger')}
          />
          <label className="sr-only" htmlFor="login-password">Password</label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            enterKeyHint="go"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={errorText ? true : undefined}
            aria-describedby={errorText ? 'login-error' : undefined}
            className={cn(fieldClass, errorText && 'border-danger')}
          />
          <p
            id="login-error"
            role="alert"
            className={cn('min-h-5 px-1 text-caption text-danger', !errorText && 'invisible')}
          >
            {errorText ?? ' '}
          </p>
          <Button
            type="submit"
            variant="accent"
            size="lg"
            loading={login.isPending}
            className="w-full"
          >
            Sign in
          </Button>
        </motion.form>
      </motion.div>
    </main>
  );
}
