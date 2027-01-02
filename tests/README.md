# Tests

Automated tests live under `tests/`:

- `tests/unit`: unit tests executed by Vitest (runs in `happy-dom`).
  Database guarantees that IndexedDB itself provides run against `fake-indexeddb`
  (`adapters/driven/database/indexedDb.integration.test.ts`).
- `tests/e2e`: Playwright E2E tests executed in Firefox.
- `tests/extension`: a short test of the packaged `.xpi` in a real Firefox (not part of `check`; CI runs it).
- `tests/live`: opt-in checks of every scraper against the real websites (not part of `check` or CI).

## Commands

- `npm run test:unit`: run unit tests (Vitest).
- `npm run test:typescript`: typecheck (vue-tsc).
- `npm run lint`: lint `src/` and `tests/` (ESLint).
- `npm run test:coverage`: unit tests with v8 coverage; fails below the thresholds in `vite.config.js` (what CI
  runs).
- `npm run test:e2e`: build (`build:dev`), then run the full Playwright suite (one config, all specs).
- `npm run test:e2e:headed` / `npm run test:e2e:ui`: run the suite headed / in Playwright UI mode against the
  existing build (no rebuild).
- `npm run test:extension`: run `tests/extension` against the `.xpi` of the last `build:prod` (see below).
- `npm run test:live`: run `tests/live` against the real websites (see below).

To run a single spec, filter by path against the existing build, e.g.
`npx playwright test tests/e2e/happy-path.spec.ts`.

## Unit Tests (`tests/unit`)

Unit tests are located in `tests/unit/**.test.ts` and follow the hexagonal architecture of `src/`:

```
tests/unit/
├── adapters/
│   ├── ui/
│   │   ├── components/           – Vue component and dialog tests
│   │   ├── composables/          – composable tests
│   │   ├── entrypoints/          – entrypoint helper tests (e.g. singleTabGuard)
│   │   ├── plugins/              – Vue plugin tests
│   │   ├── stores/               – Pinia store tests
│   │   ├── views/                – view tests
│   │   └── iconButtonNames.test.ts, validation*.test.ts
│   └── driven/
│       ├── database/             – database adapter tests (batch, repositories)
│       └── fetch/                – fetch/provider adapter tests (HTTP cache, provider utils)
├── app/
│   └── usecases/                 – use case tests
├── domain/                       – pure domain logic tests
│   ├── importExport/
│   ├── mapping/
│   ├── utils/
│   └── validation/
├── support/                      – shared test helpers
├── architecture.test.ts
└── backupImportRefresh.test.ts
```

### Test Helpers

Helpers used by unit tests live in `tests/unit/support` and are imported via the `@test/*` alias:

- `@test/pinia`
- `@test/usecases`
- `@test/mount`: mounts a component with real Vuetify, i18n, Pinia and adapters (W14). A file
  using it must call `vi.unmock("vuetify")` first.

`@test/*` is intentionally **test-only**. ESLint disallows importing `@test/*` from `src/**`.

## E2E Tests (`tests/e2e`)

E2E tests are in `tests/e2e/*.spec.ts` and run with Playwright in Firefox.

### What We Test

This repository is a Firefox WebExtension. Playwright runs the built UI pages (served via a small static HTTP server)
and injects a minimal `browser.*` stub into the page context so the app can run like a normal web page.

- `background-smoke.spec.ts`: background script registers listeners and initializes storage defaults.
- `happy-path.spec.ts`: import a backup and view Company content; add a company by ISIN.
- `dialog-actions.spec.ts`: HeaderBar dialog actions against an imported fixture — add/update/delete account,
  switch account via the TitleBar select, add/update/delete booking type, add/update/delete booking, search
  bookings, update/delete stock, show dividend (empty state), show win/loss (empty
  state), open link (no-URL notice), export database, export and import of an encrypted backup, show accounting, fade-in-stock (empty
  state; hiding a company and showing it again), manual quote refresh, the depot-sum chip, the
  `Ctrl+Alt+R` storage-reset shortcut, Help/Privacy footer navigation, and opening the settings (options) page.
- `options-page.spec.ts`: the standalone Options page — theme selection, market data provider selection, and
  the Markets/Indexes tabs (add/remove a stock exchange, toggle an index checkbox), and a startup PIN that then locks the app.

This gives reliable, fast regression coverage for:

- UI happy path flows in `entrypoints/app.html`
- background wiring logic in `entrypoints/background.html`

It is not a full "installed extension" test (no `moz-extension://` origin, no real permissions; `tests/extension` covers that), but it catches
most UI and wiring regressions in a deterministic way.

### Test Harness (`tests/e2e/support/harness.ts`)

Shared setup used by every spec file, imported via relative path (`./support/harness`):

- `startStaticServer(rootDir)`: serves a built extension folder over plain HTTP.
- `stubBrowser()`: minimal `browser.*` stub (storage, downloads, tabs, i18n, …), passed to `page.addInitScript`.
- `bootWithFixtureImported(page, repoRoot, baseUrl)`: boots the app, imports `fixtures/backup.modern.min.json`,
  sets the imported account active with `sService: "none"` (no real network calls), and leaves the app on the
  Home view with alert overlays dismissed. Used by every `dialog-actions.spec.ts` test.
- `closeAllAlerts(page)` / `waitForDialogsClosed(page)`: dismiss Vuetify alert overlays / wait for dialogs to close.
- `readStore(page, storeName)`: reads all rows of an IndexedDB object store directly, to assert on persisted state
  without depending on UI rendering.

### Fixtures

- `tests/e2e/fixtures/backup.modern.min.json`: minimal modern backup (one account, one booking type "BUY", one
  stock AAPL, one booking) imported by `bootWithFixtureImported` and used across all `dialog-actions.spec.ts`
  tests, and directly by `happy-path.spec.ts`.

### Debugging Tips

- Run headed: `npm run test:e2e:headed`
- Run UI mode: `npm run test:e2e:ui`
- On failure, Playwright keeps trace/video/screenshot artifacts (see `test-results/`).
- Each test boots its own Firefox instance and static HTTP server. `playwright.config.js` sets
  `fullyParallel: true` / unlimited workers for the default headless run, but serializes to
  `fullyParallel: false` / `workers: 1` when `--headed` is passed (see below). If app boot ever misses
  the header-visibility timeout, first check that the test called `blockExternalRequests` before
  `page.goto` (see below) — that, not worker count, was the cause every previous time.
- Leftover `firefox.exe` processes from earlier interrupted/killed runs can starve a later run of CPU/memory and
  cause the same kind of timeout on an otherwise-passing test. If a test that normally passes suddenly times out
  on app boot, check for and kill orphaned `firefox.exe` processes before assuming it's a real regression.
- `npm run test:e2e:headed` runs real, visible Firefox windows, which fight each other for OS
  foreground focus if run in parallel — background windows get input/rendering throttled by
  Windows, so synthetic clicks silently never land. `playwright.config.js` detects `--headed` and
  forces `workers: 1` / `fullyParallel: false` plus `retries: 1` (a single serialized window can
  still occasionally lack real OS focus, e.g. if the terminal/IDE holds it instead). Headless runs (`test:e2e`, CI) stay
  at `retries: 0` with full parallelism.

### App boot must never touch the real network

`blockExternalRequests(page, baseUrl)` (`support/harness.ts`) aborts every request not served by the local
static server, and **must be called before `page.goto`** in any test that boots the app.

Right after the start, the app loads exchange rates, indexes and commodities (`fetchExternalData`) from real
external sites; tests can set `sService` to `"none"` only afterward. The header no longer waits for them, but the
"market data unavailable" banner appears when they have ended, and must not depend on real sites.

`happy-path.spec.ts` used to live in its own `playwright.happy-path.config.js` with `workers: 1` because of
this: the header still waited for these sites then, so it failed at times, which was misattributed to
browser-launch contention. With the block in place the separate config was unnecessary and has been removed —
all specs now run under `playwright.config.js`.

## Extension Test (`tests/extension`)

The E2E tests load the app as a web page with a simulated `browser`. `npm run test:extension`
(`vitest.extension.config.js`) installs the finished `.xpi` in a real Firefox instead and checks what depends on
that: the app starts from the toolbar button, writes its settings, has persistent storage, stays the only app tab
and starts afresh when it comes back from the back/forward cache.

- Run `npm run build:prod` first. `EXTENSION_XPI` selects another `.xpi`, `FIREFOX_BIN` another Firefox.
- `firefox.ts` starts Firefox headless with a temporary profile, which it deletes afterward, and controls it over
  Marionette, the remote protocol built into Firefox. Your own Firefox and profiles are not touched.
- No website is contacted: every request goes to a proxy that never answers. So the test also fails if the start
  waits for the network.

## Live Tests (`tests/live`)

The unit tests parse saved HTML and stay green when a live site changes. `npm run test:live`
(`vitest.live.config.js`) runs every quote, market-data, FX (fx-rate.net, ECB) and dates scraper against the real
site instead, to detect exactly that. It is opt-in and deliberately not part of `npm run check` or CI, since it
depends on third-party sites being up and unchanged.

- `setup.ts` sends every request through Playwright's Firefox (the one the E2E suite installs), as a top-level
  navigation in a fresh context with JavaScript off, because bot protection judges the TLS fingerprint and Node's
  `fetch` differs from the extension's.
- `runGuard.ts` refuses a run within 30 minutes of the last one: repeated runs once made wallstreet-online's bot
  protection block the connection, and the installed extension shares that IP address. Set `LIVE_FORCE=1` to skip
  it (PowerShell: `$env:LIVE_FORCE=1; npm run test:live`).

## Directory Structure

### Directories

- `e2e/`
- `extension/`
- `live/`
- `unit/`

