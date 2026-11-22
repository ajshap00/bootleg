# App shell

The shell is the frame around every page: bottom tab bar on phones, sidebar on desktop, with Home, Search and Library routes.

## Sub-features
- `shell-render` the page loads titled `Bootleg` with a visible `Primary` navigation, no console errors.
- `shell-nav` choosing Search goes to `/search` and marks the link `aria-current="page"`; Home returns to `/`.
- `shell-fit` no horizontal overflow at 390x844 or 1440x900.

## How to get to it (user POV)
- Open `/` in a browser (installed PWA or tab). Phone width shows the TabBar, wide screens the Sidebar.

## Driving it with Playwright harness
Preconditions: instance launched and doctor clean; `verify` logged in via `apiLogin`.
- **Run.** `harness/run.sh shell` (add `BROWSER=webkit` for WebKit). Observable: every line `PASS`, exit 0.
- **Nav.** The journey clicks `link Search` inside the visible `Primary` nav and waits for `/search`.
- **Proof.** `evidence/<RUN_ID>/shell/{mobile,desktop}-{home,search}.png`, `*-primary-nav.aria.yml`, `result.json`.

## Gotchas
- Both nav variants may be in the DOM; scope with `.locator('visible=true')`.
- Routes besides `/` are placeholders until later phases land; the journey only asserts navigation, not page content.
- Stale `frontend/dist` is the usual cause of "this change is not showing".
