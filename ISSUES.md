# ISSUES — weaknesses of the app, 2026-12-20

## Scope & method

A report-only survey (nothing fixed in the survey itself; see *Fix status* below) on branch `dev-809` at `b8c04cc`. It asks a different
question from the bug audits before it: not "where does the code do the wrong thing" but
"where is the app weak as a product": data safety, privacy, dependence on external sites,
performance, missing features, test strategy and maintainability. Many entries are design
trade-offs rather than defects; each says which.

The evidence comes from the manifest, `package.json`, the CI workflow, targeted reads of the
code cited, and the earlier audits of this tree (every `src/` file was read at least twice in
2026-12). Every weakness found is listed, up to the cap of 99; there are 38.

Tags: **Verified** means the code or config cited shows it directly. **Reasoned** means it
depends on behavior outside the repo (browser, websites) that I inferred but did not run.

Severity here means product risk, not bug severity: **High** can lose data or mislead in
normal use, **Medium** hurts a common workflow, **Low** is a real but limited weakness,
**Info** is a trade-off or a gap worth knowing about.

## Summary

| # | Severity | Tag | Area | Weakness | Status |
|---|----------|-----|------|----------|--------|
| W1 | High | Reasoned | data safety | The only copy of all data lives in the browser profile, with no automatic backup or backup reminder | Fixed |
| W2 | Medium | Verified | data safety | Import replaces the whole database; there is no merge and no per-account restore | Deferred (feature) |
| W3 | Medium | Verified | market data | Every quote, date, index, commodity and FX rate comes from scraping HTML on 8 sites | Accepted |
| W4 | Low | Verified | data safety | Deleting an account, booking or stock is permanent: no undo, no trash | Fixed |
| W5 | Low | Verified | data safety | Opening the database after downgrading the extension fails with a generic error and a Retry that can never work | Fixed |
| W6 | Low | Verified | privacy | Each quote and date lookup tells a third-party site which ISINs you hold | Fixed (disclosed on the privacy page) |
| W7 | Low | Verified | privacy | Data is not encrypted at rest, and the backup file is plain JSON | Partly fixed (privacy note); encryption deferred |
| W8 | Low | Verified | market data | One FX source (fx-rate.net); if it fails, quotes are shown unconverted | Accepted |
| W9 | Low | Verified | market data | finanzen.net is still offered everywhere though it blocks the extension | Fixed (removed) |
| W10 | Low | Verified | currency | Accounts can only be in EUR or USD | Deferred (feature) |
| W11 | Low | Verified | market data | A quote's currency is guessed from page text; an undetected currency is not converted | Accepted |
| W12 | Low | Verified | performance | `portfolio.active` costs O(stocks × bookings) and is recomputed after every quote write | Fixed |
| W13 | Low | Verified | testing | `test:e2e` is not part of CI | Fixed |
| W14 | Low | Verified | testing | Almost no Vue component is unit-tested | **Open** (in progress) |
| W15 | Low | Verified | testing | No test-coverage measurement | Fixed |
| W16 | Low | Verified | features | No CSV or tax-year export; the only export is the full JSON backup | Deferred (feature) |
| W17 | Low | Verified | maintainability | Very large modules, inflated by long history comments | Deferred (feature) |
| W18 | Info | Verified | data safety | Money is held as floating-point numbers rounded with `round2`, not as integer cents | Deferred (feature) |
| W19 | Info | Verified | data model | Holdings below 0.1 shares count as sold out | Kept (earlier decision) |
| W20 | Info | Verified | data safety | No sync between devices or browser profiles | Deferred (feature) |
| W21 | Info | Verified | privacy | All 9 host permissions are required up front; none is optional | Deferred (feature) |
| W22 | Info | Verified | privacy | The `tabs` permission is held only for the single-tab guard | Accepted |
| W23 | Info | Reasoned | market data | Quote requests have no global concurrency limit or per-host pacing | Fixed |
| W24 | Info | Verified | performance | The HTTP cache is in memory only, so every app start refetches everything | Accepted |
| W25 | Info | Reasoned | performance | The whole active account is held in memory | Accepted |
| W26 | Info | Verified | market data | Dates come from only two sources (one since W9) | Accepted |
| W27 | Info | Verified | UX | Adding a currency pair now needs a working connection | Kept (earlier decision) |
| W28 | Info | Verified | UX | Switching a depot off hides that account's remaining stocks | Kept (earlier decision) |
| W29 | Info | Verified | UX | Only one app tab: two accounts cannot be viewed side by side | Kept (earlier decision) |
| W30 | Info | Verified | UX | A hidden shortcut (Ctrl+Alt+R) resets all settings | Fixed |
| W31 | Info | Verified | platform | Firefox only, and Firefox 150 or newer | Deferred (feature) |
| W32 | Info | Verified | i18n | Only German and English | Deferred (feature) |
| W33 | Info | Reasoned | testing | Scraper tests use saved HTML; nothing notices when a live site changes | Fixed |
| W34 | Info | Verified | testing | The single-tab guard is never tested with two real tabs | Accepted |
| W35 | Info | Verified | testing | Plugins and entrypoints have no unit tests | Fixed |
| W36 | Info | Verified | tooling | ESLint does not check `tests/` | Fixed |
| W37 | Info | Verified | tooling | Two unused dev dependencies, and Chrome typings in a Firefox-only build | Fixed |
| W38 | Info | Verified | maintainability | Settings and data have two persistence layers with different rules | Accepted |

## Still to do

Everything else in the table is fixed, deferred by the user's choice, kept as an earlier
decision, or accepted (see *Fix status* below). Open work:

- [ ] **W14, rest of step 1:** mounted contract tests with real Vuetify (`@test/mount`, as in
  `AddBooking.test.ts`) for the remaining three forms and their dialogs:
  - [ ] `AccountForm` with `AddAccount` and `UpdateAccount` (IBAN/SWIFT rules, the blank-IBAN
    lock-out from 2026-08, the depot switch)
  - [ ] `BookingTypeForm` with `AddBookingType`, `UpdateBookingType` and `DeleteBookingType`
    (case-insensitive duplicate name, role conflicts)
  - [ ] `StockForm` with `AddStock` and `UpdateStock` (ISIN/symbol rules, the update-only fields)
  - [ ] Then raise the `.vue` coverage threshold in `vite.config.js` to just below the new value.
- [ ] **Small cleanup:** `tests/unit/adapters/ui/components/dialogs/ShowAccounting.test.ts` never
  touches the component; it sums bookings inside the test itself. Replace it with a mounted
  test or delete it (the dialog's logic is tested in `accountingRows.test.ts`).

Optional, not planned: moving the remaining script logic out of `UpdateBookingType.vue` (a
status-to-message switch) and `AppIndex.vue` (app-shell wiring).

## Fix status (2026-12-20)

Scope chosen by the user: the concrete fixes only. Multi-day features and the user's earlier
decisions stay as they are. All fixes are committed and pushed on `dev-809`. Latest state (2026-12-20, `de660ac`):
`npm run check` passes with 1304 unit tests, `npm run test:coverage` passes its thresholds,
and CI (run 50618366569) passed with 36/36 e2e tests. `test:e2e` was not run locally.

### Fixed

| # | Fix | Verified by |
|---|-----|-------------|
| W1 | New setting `sLastExport`, written after an export that was not cancelled (a cancelled "Save as" does not count). At app start, with data present, a persistent reminder appears when no export was ever made or the last one is 30+ days old (`isBackupReminderDue` in `domain/logic.ts`). The Ctrl+Alt+R settings reset keeps the export date. | logic tests (rule), useExportDialog tests (recorded after export, not after cancel, failure does not fail the export) |
| W4 | After a booking, company or account is deleted, a toast offers **Undo** for 10 s (it replaces the former modal "deleted" alert; the confirmation before the delete stays). Undo puts the records back with their original ids in one transaction of `add`s, never `put`, so a taken id fails instead of overwriting; an account comes back with all its bookings, booking types and stocks and becomes active again. Refused with "data has changed since" when its booking type, stock or account is gone, or its id, IBAN or ISIN is taken; a booking that would now oversell is refused like a save. Only the last deletion can be undone, once; an import withdraws a pending undo. See `src/app/usecases/docs/undo-delete.md`. | usecase tests (restore, conflicts, constraint mapping, other-account restore), undo store tests (expiry, replace, once), useMenu tests (offer + restore), import test (withdrawn before the write); 2 new e2e tests (booking, account) |
| W5 | A `VersionError` on open gets its own code (`#dcv`), passes through `appAdapter` unwrapped, and AppIndex shows "data created by a newer version" without the Retry button. | connectionManager and appAdapter tests |
| W6, W7 | Privacy page: states that the quote provider learns which securities are held, and that data and backups are not encrypted. **Corrected 2026-12-20 (W6):** the first note offered "switch the quote service off" as the way to avoid it, but date lookups send the same ISINs to the dates provider (onvista or finanzen.net) and keep running with the quote service on "Disabled" (`useOnlineStockData.ts`: the date request is not gated; only quotes, FX, indexes and commodities check for `none`). The note now names the dates provider and the IP address, says that "Disabled" stops only the quote requests, and the "Internet connections" paragraph lists the date downloads. | text only; gate read in code |
| W12 | The bookings store groups bookings by stock once per bookings change; the per-stock getters read only that stock's group. | bookings store test (adds, moves, removals) |
| W13 | CI gets an `e2e` job (Playwright Firefox, artifacts on failure). | first CI run (50605664593, 2026-12-20): 34/34 e2e passed, coverage thresholds met |
| W15 | `npm run test:coverage` (v8), thresholds just below the measured values; CI runs the unit tests under it. Since W14, `.vue` files are measured too, under their own lower threshold. | local run |
| W23 | At most 4 concurrent requests per host; a slot is held for the request and body read only, and a waiting request can be aborted. | httpClient tests (cap, host independence, abort while waiting) |
| W30 | The help text already documented Ctrl+Alt+R but said it resets "all the extension's data"; it resets settings only (accounts, bookings and stocks stay). Corrected in de/en. | e2e test `keyboardShortcut` documents the real scope |
| W9 | finanzen.net removed completely: quote provider, dates source and commodity/index source, its host permission, and the two settings that chose it (the dates and market-data selectors on the Services tab, each left with one source). On install/update a stored `sService` of `fnet` is reset to the default, and `sMarketDataService`/`sDatesService` are deleted (`RETIRED_STORAGE_KEYS`). The connectivity probe now asks wallstreet-online. The privacy page names onvista as the only dates provider. | storageAdapter tests (reset, retired keys), fetch tests (probe target, onvista backoff tests moved over from the finanzen.net path), type-check |
| W33 | `npm run test:live`: opt-in check of every scraper against the real sites (not in `check`, not in CI). | run once, see new findings below |
| W35 | Unit tests for `currencySync`, `themeSync` and `router`. | 16 tests |
| W36 | `npm run lint` covers `tests/` (it was already clean). | lint run |
| W37 | Removed `@mdi/font`, `chrome-types` and `@types/chrome`. | type-check and dev build |

### Deferred by the user's choice

- **Features:** W2 (per-account restore), W7 (encryption beyond the privacy
  notice), W10 (more account currencies), W16 (CSV export), W18 (integer cents), W20 (sync),
  W21 (optional host permissions), W31 (other browsers), W32 (more languages), W17 (module
  split).
- **Earlier decisions kept:** W19 (0.1-share threshold), W27 (offline pair refusal), W28
  (hidden former-depot stocks), W29 (single app tab).
- **Not fixable in code / accepted:** W3 and W8 (scraping and a single FX source are the data
  model; W33 now detects breakage), W11, W22, W24, W25, W26, W34, W38.
- **In progress:** W14 — steps 2–4 done, step 1 partly (see *Still to do* and the W14 section).

### Findings from the `test:live` runs

| # | Severity | Tag | Finding |
|---|----------|-----|---------|
| L1 | Medium | Verified | **Fixed: provider removed.** `m.aktiencheck.de` no longer exists (NXDOMAIN, also from 1.1.1.1). A replacement on the new `aktiencheck.de` was re-checked on 2026-12-20 and rejected. The stock pages themselves would work: `/aktien/<name>-aktie` is server-rendered and embeds a clean quote object (price, high, low, previous close, currency, exchange, timestamp; data licensed from TwelveData). But there is no script-less way from an ISIN to that page: `/suche?q=<ISIN>` loads its results with JavaScript, the stock sitemap lists only name-based URLs, and the endpoint the search calls (`/api/market/`) is undocumented. On top of that, the site's `robots.txt` disallows everything for unlisted agents and states (2026-12-11) that data collectors are kept out by the Vercel firewall, so a scraper would likely end up blocked like finanzen.net (W9). The provider, its host permission and its tests are gone. `installStorageLocal` (run on every extension update) resets a stored quote service that is no longer in `FETCH.PROVIDERS` to the default (wallstreet-online); without that, every quote refresh would have failed with a non-recoverable "unknown service" error. `providerUtils.parseCurrency` lost its only caller and was removed too (`dce9032`); `detectCurrency` is the one currency rule left. Since the survey, the manifest lists 8 host permissions, not 9 (W21). |
| L2 | — | Verified | **Not a bug (withdrawn).** fx-rate.net challenged Node's `fetch` (Cloudflare, TLS fingerprint), but real Firefox gets the page with the rate. The live suite now sends every request through Playwright's Firefox, without page scripts and without carried-over cookies, as the extension does; fx-rate.net passes. |
| L3 | Info | Verified | Correction to W9: finanzen.net blocks script-less requests with an Akamai interstitial. Its market data gets through sometimes, quotes and dates practically never (the first run's "DAX and gold work" came from Node and did not hold up in Firefox). Was listed in `KNOWN_BLOCKED`; the provider is now removed (W9), so that list is empty. |
| L4 | Info | Verified | Running the live suite about six times within minutes made wallstreet-online's bot protection (Myra) challenge the whole connection, the installed extension included. The suite's header now warns against repeated runs, and `tests/live/runGuard.ts` (Vitest `globalSetup`) refuses a run that starts within 30 minutes of the last one, before Firefox launches or any request goes out; `LIVE_FORCE=1` overrides it. |

---

## Data safety

### W1 — The only copy of all data lives in the browser profile (High, Reasoned)

- **Where:** IndexedDB of the extension's origin; export is the manual "Export database"
  action only. No code schedules, reminds about or records a backup (no `lastExport`-style
  setting exists).
- **Weakness:** A lost or reset Firefox profile, a disk failure, or removing the extension
  deletes every account, booking and stock. Firefox removes an extension's storage when the
  extension is uninstalled (Reasoned: browser behavior, not reproduced). For an app whose whole
  purpose is a long financial history, this is the largest single risk.
- **Direction:** Record the last export date and remind after N days or N new bookings;
  optionally write a rolling backup through the `downloads` permission the app already has.


### W4 — Deletions are permanent (Low, Verified)

- **Where:** account delete (`deleteAccountRecords`, cascading to its bookings, stocks and
  booking types), booking and stock delete via the row menu.
- **Weakness:** One confirmation, then gone. Together with W1 and W2, a mistaken account
  delete is recoverable only by a full restore that loses everything entered since the backup.
- **Direction:** A soft-delete or an "undo" toast for the last deletion.
- **Fixed 2026-12-20:** undo toast, see *Fix status*.

### W5 — A downgrade cannot open the database (Low, Verified)

- **Where:** [`/src/adapters/driven/database/connectionManager.ts`](/src/adapters/driven/database/connectionManager.ts) `request.onerror`.
- **Weakness:** If an older build is installed over a newer one, IndexedDB refuses to open the
  higher-version database (`VersionError`). The app reports the generic database error and
  offers Retry, which can never succeed, and nothing tells the user why.
- **Direction:** Detect `VersionError` and say "this data was created by a newer version".

### W18 — Money as floating point (Info, Verified)

- **Where:** `cDebit`/`cCredit`/fees/taxes are `number`;
  [`/src/domain/utils/utils.ts`](/src/domain/utils/utils.ts) `round2`.
- **Trade-off:** Works for the amounts involved and is rounded at aggregation points, but
  totals over many bookings depend on where rounding happens. Integer cents would remove the
  class of error.

### W19 — Holdings below 0.1 shares count as sold out (Info, Verified)

- **Where:** `PORTFOLIO.MINIMUM_THRESHOLD` (0.1) in
  [`/src/domain/constants/core.ts`](/src/domain/constants/core.ts), used by the FIFO and depot
  calculations in [`/src/domain/logic.ts`](/src/domain/logic.ts).
- **Trade-off:** A deliberate product tolerance (kept by user decision on 2026-12-18), but a
  savings plan's small fractional remainder disappears from the depot value.

### W20 — No sync between devices (Info, Verified)

- Settings use `storage.local`, data IndexedDB; neither syncs. Using the app on two computers
  means moving backups by hand, which W2 makes lossy.

## Privacy & permissions

### W6 — Holdings are disclosed to third-party sites (Low, Verified)

- Each quote and date lookup sends an ISIN to the chosen provider, for every held stock on the
  page. Together with the browser's own identifiers, a provider can see the composition of the
  portfolio. Inherent to scraping public pages; the privacy page should state it plainly, and a
  "fetch quotes only on demand" mode would reduce it.

### W21 — All host permissions required up front (Info, Verified)

- [`/manifest.json`](/manifest.json) lists 9 hosts as `host_permissions`; there is no
  `optional_host_permissions`. A user who only uses one provider still grants all nine.

### W22 — `tabs` permission for the single-tab guard (Info, Verified)

- `tabs` lets the extension read the URL of every open tab; it is used to find duplicate app
  tabs. Querying by the extension's own URL may need less, but this was not checked.

## External data

### W3 — Everything depends on scraping (Medium, Verified)

- **Where:** [`/src/adapters/driven/fetch/providers/`](/src/adapters/driven/fetch/providers/)
  and [`/src/adapters/driven/fetchAdapter.ts`](/src/adapters/driven/fetchAdapter.ts); hosts in
  the manifest: tradegate (2), fx-rate.net, goyax, wallstreet-online, onvista, tagesschau
  (finanzen.net and aktiencheck were removed in 2026-12).
- **Weakness:** A markup change on any of these sites silently breaks that data until the code
  is updated, and the 2026 history shows it happens (finanzen.net's bot protection, goyax label
  changes, an onvista dates table). There is no API with a contract behind any of it.
- **Direction:** Keep at least two working providers per data kind and fall back
  automatically; see also W33.

### W8 — One FX source (Low, Verified)

- Base rates come only from fx-rate.net. When it fails, `curUsd`/`curEur` stay 1 and quotes
  in the other currency are shown unconverted; only the degraded-fetch banner hints at it.

### W9 — finanzen.net is offered though it blocks the extension (Low, Verified) — fixed

- Its Akamai protection 403s the extension (recorded 2026-08-08); defaults were moved away,
  but it was still selectable for quotes, dates and market data, where it failed.
- **Fixed 2026-12-20 by removing it** (see *Fix status*). Dates now come from onvista
  only, and commodities/indexes from wallstreet-online only (W26).

### W10 — Only EUR and USD accounts (Low, Verified)

- `CURRENCIES.SUPPORTED = ["EUR", "USD"]`. A CHF or GBP account is not possible, even though
  quotes in those currencies are now converted.

### W11 — Quote currency is guessed (Low, Verified)

- Each provider detects the currency from symbols or text on the page, with a US-ISIN → USD
  fallback. A page that shows no currency leaves the quote unconverted.

### W23 — No global request pacing (Info, Reasoned)

- A page refresh fires its quote requests in parallel, and the holding sweep walks every page;
  retries back off 1 s, 2 s. There is no per-host limit, which is the usual trigger for bot
  protection like finanzen.net's.

### W26 — Dates from only two sources (Info, Verified)

- onvista and finanzen.net; with W9, effectively one. Since finanzen.net was removed (W9),
  onvista is the only one, and there is no dates setting any more. The same holds for
  commodities and indexes (wallstreet-online only).

## Performance

### W12 — `portfolio.active` is O(stocks × bookings) (Low, Verified)

- **Where:** [`/src/adapters/ui/stores/portfolio.ts`](/src/adapters/ui/stores/portfolio.ts)
  `active`: for each active stock it calls `portfolioByStockId`, `investByStockId` and
  `hasStockID`, each a scan over all bookings.
- **Weakness:** The computed depends on every stock's fields, so each quote write
  (`mValue` etc.) invalidates it, and the next read rescans. Fine for hundreds of bookings;
  grows quadratically with a long history.
- **Direction:** Group bookings by stock id once per bookings change, then look up.

### W24 — In-memory HTTP cache only (Info, Verified)

- [`/src/adapters/driven/fetch/httpCache.ts`](/src/adapters/driven/fetch/httpCache.ts) is a
  `Map`; every app start refetches indexes, commodities, rates and quotes.

### W25 — Whole active account in memory (Info, Reasoned)

- All of the active account's bookings are loaded into Pinia. Not a problem at today's sizes;
  untested beyond them.

## UX & features

### W16 — No CSV or tax-year export (Low, Verified)

- No CSV anywhere in `src/`. Accounting, dividend and win/loss views are read-only dialogs;
  handing figures to a tax advisor or a spreadsheet means retyping them.

### W27 — Adding a currency pair needs a connection (Info, Verified)

- Introduced deliberately on 2026-12-19 (N3): the pair is checked against a live rate before
  it is saved, so offline it is refused.

### W28 — Switching a depot off hides remaining stocks (Info, Verified)

- Decided 2026-12-20: "no depot" means "no company view", so a former depot account's stocks
  are unreachable until the depot is switched on again.

### W29 — Only one app tab (Info, Verified)

- `singleTabGuard.ts` closes a second app tab by design, so two accounts cannot be compared
  side by side.

### W30 — Ctrl+Alt+R resets all settings (Info, Verified)

- Confirmed by a dialog, but undiscoverable and one slip away from losing the provider,
  exchange and index selection.

### W31 — Firefox 150+ only (Info, Verified)

- `strict_min_version: "150.0"`, gecko-only manifest; no Chromium build.

### W32 — German and English only (Info, Verified)

## Testing & tooling

### W14 — Components barely unit-tested (Low, Verified)

- Only three unit test files mount anything; dialogs and views are covered by e2e alone. The
  2026-08 finding that form validation had never run in any of the 8 dialogs is the kind of
  defect this lets through.
- **Step 1 started (2026-12-20):** form contract tests with real Vuetify.
  `tests/unit/support/mount.ts` mounts a component with real Vuetify, i18n, Pinia and the
  real validation and task adapters. Its helpers type strings into fields by label, the way
  a user does. Pilot: `AddBooking.test.ts` (9 tests) and `UpdateBooking.test.ts` (5). Both
  2026 count bugs were put back one at a time to check: the `typeof v === "number"` count
  rule and the string `cCount` from the mapper each fail 2 tests. The test config now loads
  the Vue and Vuetify plugins, so coverage includes `.vue` files under their own threshold
  (12% today). `.ts` keeps its old one.
  Still open in step 1: AccountForm, BookingTypeForm and StockForm with their dialogs.
- **Step 2 done (2026-12-20):** logic moved out of the large components into plain modules
  with their own tests. Every move was checked by putting a key guard back wrong and seeing
  a test fail.
  - `TitleBar` → `useAccountSwitch` (switch, rollback, stale selections) and
    `useConnectionStatus` (probe, online/offline events).
  - `ShowAccounting` → `accountingRows.ts`. Old and new rendered identical tables for every
    year selection.
  - `HomeContent` → `useResetStorage` (the Ctrl+Alt+R flow).
  - `DynamicList` → `useDynamicList`.
  - `BookingForm`: the per-role field rules existed in three copies (the form's visibility,
    `mapBookingFormToDb`, and the import's `applyBookingRoleInvariants`), kept in step by
    a comment. Now one domain function, `bookingFieldsForRole`; a mounted test checks that
    the form shows exactly its fields.
  - Update dialogs → `recordToForm.ts`, round-trip tested (record → form → record is
    unchanged for each booking role, a stock and an account).
  - Left in place: `UpdateBookingType` (only a status-to-message switch) and `AppIndex`
    (not in the plan; app-shell wiring).
- **Step 3 done:** coverage counts `.vue` files under their own threshold. Both thresholds
  were raised after step 2: `.ts` 88.1% statements, `.vue` 15.8%.
- **Step 4 (decision):** the display-only components (`FooterBar`, `HelpContent`,
  `PrivacyContent`, the selectors, `ContentCard`) stay with e2e. Unit tests there would only
  restate the markup.
- Side fix: under coverage, with the mounted Vuetify tests running in parallel,
  `architecture.test.ts` sometimes passed the 5 s timeout. It walked and parsed `src/` once
  per test. Now it parses once, takes milliseconds per test, and has an explicit timeout.

### W15 — No coverage measurement (Low, Verified)

- No coverage provider or threshold in the Vitest setup, so untested code is found only by
  reading.

### W33 — No live check for scraper drift (Info, Reasoned)

- Provider tests parse saved HTML; they stay green when the live site changes. An opt-in,
  non-CI smoke run against the real sites would catch drift before users do.

### W34 — Single-tab guard not tested with two tabs (Info, Verified)

- The e2e `stubBrowser()` does not stub `tabs.getCurrent`/`tabs.onCreated`, so only the
  fail-open paths run.

### W35 — Plugins and entrypoints without unit tests (Info, Verified)

- `currencySync.ts`, `themeSync.ts`, `router.ts`, `errorHandling.ts`, `options.ts`, `app.ts`,
  `background.ts` (the last has an e2e smoke test only).

### W36 — ESLint skips `tests/` (Info, Verified)

- `"lint": "npx eslint --ext .ts,.vue src/"`.

### W37 — Unused dependencies and Chrome typings (Info, Verified)

- `@mdi/font` and `chrome-types` are referenced nowhere. `@types/chrome` is in
  `tsconfig.json`'s `types`, so `chrome.*` calls type-check in a Firefox-only build.

## Maintainability

### W17 — Large modules with long history comments (Low, Verified)

- `appAdapter.ts` 916 lines, `fetchAdapter.ts` 843, `logic.ts` 838, `settings.ts` 727. A large
  share is narrative comments on past bugs ("used to…"). They carry real rationale and were
  deliberately kept, but they make the current behavior slower to find; a short "why" in the
  code plus the history in git would read faster.

### W38 — Two persistence layers with different rules (Info, Verified)

- Settings live in `storage.local` with echo filtering and per-key setters; data in IndexedDB
  with repositories and transactions. The active account id sits in the first and points into
  the second, and keeping the two consistent (import rollback, account delete, cross-context
  echoes) has produced a steady series of fixes through 2026.
- **Checked 2026-12-20: move everything into IndexedDB?** No. `storage.onChanged` is how
  settings reach the other contexts (options page → app, `sDebugLogs` → background), and
  IndexedDB has no change events; the background's `installStorageLocal` would have to open
  the database (and could block its upgrades); settings would fail together with the data
  (today the error screen still renders themed); import and the Ctrl+Alt+R reset would need
  new rules; and settings could no longer move to `storage.sync` cheaply (W20).
- **Checked 2026-12-20: move only `sActiveAccountId`?** It is the one key that points into
  the data, and the hand-written compensation exists because of it.
  - *No other context reacts to it.* The options page loads it but never loads accounts
    (`options.ts:48`), the background listens only to `sDebugLogs` (`background.ts:143`), and
    only one app tab can exist. The `storage.onChanged` path is not needed for this key.
  - *Schema version.* A new object store means version 31. A downgrade is covered by W5, but
    `CURRENT_VERSION` is also stamped into every backup (`exportHelpers.ts:19,35`) and older
    builds refuse a higher one (`validator.ts:61`), so every new backup would be refused by
    version-30 builds although its format is unchanged. A flag on the account record avoids
    the bump (no schema change for a new field), costs two row writes per account switch, and
    lets a backup carry the active account instead of import guessing the first one
    (`import.ts:211`). Either way the existing value cannot be copied inside
    `onupgradeneeded` (`storage.local` is async, the upgrade transaction would commit first);
    it needs a one-time copy after open.
  - *Size.* Writers: `portAdapters.setActiveAccountIdPersisted` (account add/delete, import,
    `useImportDialog`, `HomeContent`), `TitleBar.vue:228-232`, the import rollback
    (`import.ts:251-255`). Readers: `settings.ts` (load, change handler, setter) and the
    `appAdapter` boot (`storageReadOk`, ~line 874). Plus an account-repository write that
    joins the account change's transaction, and the post-open copy. About 10 source and 15
    test files (~12 of 20 unit-test files; e2e seeding in `harness.ts:357` and
    `happy-path.spec.ts:132`, assertions in `dialog-actions.spec.ts:438,871` and
    `background-smoke.spec.ts:150`). Estimate 1½–2 days.
  - *Verdict.* Worth it only if the id is written in the same IndexedDB transaction as the
    account change; then the three compensation paths (account add, delete, import rollback)
    and TitleBar's echo handling go away. As a separate write it only relocates the problem.
    The current compensation code is tested and the 2026-12 audits found nothing new in it,
    so W38 stays Info; fold the move (account-flag variant, no version bump) into the next
    larger change to accounts or import.
