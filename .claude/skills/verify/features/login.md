# Login

A user signs in with username and password and gets an HttpOnly `bootleg_session` cookie; every other API call needs it.

## Sub-features
- `login-api` API login puts the cookie into the browser context; the page's own fetches are authenticated. Built.
- `login-page` the `/login` UI form. Pending: feature not built yet.
- `login-gate` unauthenticated visit redirects to `/login`. Pending: feature not built yet.
- `login-bad` wrong password shows an error and stays logged out. Pending.

## How to get to it (user POV)
- Open the app signed out (planned: lands on `/login`).

## Driving it with Playwright harness
Preconditions: launched instance; user `verify` / `verify-pass-123`.
- **API login (built).** `harness/run.sh login-api`. Observable: anonymous `/api/auth/me` is 401; after `apiLogin` the cookie exists and an in-page `fetch('/api/auth/me')` returns 200 with `username: verify`. Evidence: `evidence/<RUN_ID>/login-api/`.
- **Login page (pending).** Intended: new context without `apiLogin`; goto `/`; expect redirect to `/login`; `getByLabel('Username')` and `getByLabel('Password')` fill; `getByRole('button', {name: 'Sign in'})` click (confirm names from the built page); expect URL `/` and `/api/auth/me` 200. Then wrong password: expect an alert/error text and `/api/auth/me` still 401. Screenshot both viewports.

## Gotchas
- pending: feature not built yet (login page, gate, bad-password). Report as "not built", not as passed. Fill in real labels when the page lands.
- Cookie is `Secure` only when `BOOTLEG_SECURE_COOKIE=1`; verification runs leave it unset (http://127.0.0.1).
