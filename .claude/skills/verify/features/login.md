# Login

A user signs in with username and password and gets an HttpOnly `bootleg_session` cookie; every other API call needs it.

## Sub-features
- `login-api` API login puts the cookie into the browser context; the page's own fetches are authenticated. Built.
- `login-page` the `/login` UI form (`features/auth/LoginPage.tsx`). Built, journey `login-ui`.
- `login-gate` unauthenticated visit redirects to `/login` (all routes behind RequireAuth). Built, `login-ui`.
- `login-bad` wrong password shows `Wrong username or password.` in a `role=alert` and stays logged out. Built, `login-ui`.

## How to get to it (user POV)
- Open the app signed out: lands on `/login`.

## Driving it with Playwright harness
Preconditions: launched instance; user `verify` / `verify-pass-123`.
- **API login (built).** `harness/run.sh login-api`. Observable: anonymous `/api/auth/me` is 401; after `apiLogin` the cookie exists and an in-page `fetch('/api/auth/me')` returns 200 with `username: verify`. Evidence: `evidence/<RUN_ID>/login-api/`.
- **Login page (built).** `harness/run.sh login-ui` (works against the built app via the launch port or the vite dev port). Fresh context, no `apiLogin`: goto `/`, expect URL `/login`; `getByLabel('Username')` / `getByLabel('Password')` (sr-only labels) and `getByRole('button', {name: 'Sign in'})`. Wrong password: `getByRole('alert')` text matches /wrong username or password/i, URL stays `/login`, in-page `/api/auth/me` is 401. Right password: URL `/`, `/api/auth/me` 200, Primary nav visible. Both viewports. Screenshots `<vp>-login.png`, `-login-error.png`, `-home-after-login.png`. Expected 401s from the bad login and anon probe are filtered from the error check.

## Gotchas
- The login form shakes on error; wait for the alert text, not a fixed delay.
- `BASE_URL` is derived from `VERIFY_PORT` by `scripts/env.sh`; to drive vite dev set `VERIFY_PORT=<vite port>`, not `BASE_URL`.
- Cookie is `Secure` only when `BOOTLEG_SECURE_COOKIE=1`; verification runs leave it unset (http://127.0.0.1).
