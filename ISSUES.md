# src/ audit — 2026-12-19, round 4 (full tree, re-check of rounds 1–3)

## Scope & method
- All `.ts`/`.vue` files under `src/` (plus `style.css`, `vue-shims.d.ts`, entrypoint `.html`)
  read in full by 4 parallel read-only subagents: domain + app (48), adapters/driven +
  container/context (35), ui/components + views (47), ui/stores + composables + entrypoints +
  plugins + validationAdapter (41). Each also reviewed every commit since `9d57de6` in its area,
  with extra scrutiny of round 3's fixes.
- Every finding below was re-checked by hand against current code (Vuetify claims against
  `node_modules/vuetify` 3.13.8).
- Locale files: `lint:i18n` passes (now type-aware); de/en `gui.json` 288/288 leaves,
  `messages.json` 19/19 keys; 0 placeholder-token mismatches.

## Findings

### R4-1 — Medium — the stock table can mount on a page past the end and show "no data"
- **File:** `src/adapters/ui/views/CompanyContent.vue` (`:page="runtime.stocksPage"`, `onBeforeMount`)
- **Issue:** `runtime.stocksPage` is only written by `onUpdatePage` and never reset on an account
  switch, import or account delete (all happen while CompanyContent is unmounted). Vuetify's
  page clamp in `VDataTable/composables/paginate.js` is deliberately not `immediate`, and with
  the items already loaded neither `page` nor `pageCount` changes after mount, so it never fires.
- **Failure scenario:** account A, 25 stocks, 10 per page, user on page 3 → Home → switch to
  account B with 6 stocks → Company: the table shows "no data" and a "21–6 of 6" footer, and
  `loadRequiredPages(3)` fetches nothing, for an account that has stocks.
- **Suggested fix:** clamp `runtime.stocksPage` to the current page count at the top of
  `onBeforeMount`.
- **Status:** fixed — `onBeforeMount` clamps `runtime.stocksPage` to the last page (no view test harness; not unit-tested)

### R4-2 — Low — the "exchange rates unavailable" banner stays silent when the base rate failed
- **File:** `src/adapters/driven/appAdapter.ts` (`getStatus`: `exchanges: infoExchanges.size > 0`)
- **Issue:** the status ignores whether the base pair that feeds `curUsd`/`curEur` arrived.
- **Failure scenario:** EUR account with `exchanges = ["EURUSD", "EURCHF"]`; the EURUSD page
  fails (`fetchExchangesData` returns `[]`), EURCHF succeeds → `curUsd` stays at the fallback 1,
  every USD-quoted stock is shown unconverted as EUR, and no warning appears.
- **Suggested fix:** in `getStatus`, also require each non-self base pair's divisor to have
  been fetched (read from `runtime`, so `AppIndex`'s computed stays live).
- **Status:** fixed — `applyBaseExchangeResult` records in `runtime.baseRatesOk` whether every requested base pair arrived (only once the fetch settles, so the banner never flashes mid-refresh); `getStatus` requires it; test fails without the fix

### R4-3 — Low — `updateDates` can write a stock's dates onto another stock after an import
- **File:** `src/adapters/driven/database/repositories/stockRepository.ts` (`updateDates`)
- **Issue:** it merges into whatever row has that cID when its transaction runs. An import
  restores rows with their original cIDs and bumps the page generation only after it finishes.
- **Failure scenario:** a date lookup is in flight; the user imports a backup whose active
  account keeps the same cID; the lookup resolves while the import transaction is open and
  queues `updateDates` behind it → the backup's stock with that cID (possibly a different
  company) gets the old stock's meeting/quarter dates and a 7-day `cAskDates` throttle. Latent
  while finanzen.net 403s every date lookup.
- **Suggested fix:** pass the ISIN the dates were fetched for and skip a row whose `cISIN`
  differs.
- **Status:** fixed — `updateDates(id, isin, dates)` skips a row whose `cISIN` differs; 1 test

### R4-4 — Low — `compareIsoDateDesc` became ~10× slower (regression from `be5bd2d`)
- **File:** `src/domain/utils/utils.ts` (`isoSortKey`)
- **Issue:** each key now parses the string twice (`isValidISODate`, then `utcDate`) and
  allocates up to three `Date`s, for both operands of every comparison.
- **Failure scenario:** 10,000 bookings: the boot / account-switch / import sort in
  `initializeRecords` goes from ~40 ms to ~350 ms on the main thread; `portfolio.active`'s
  per-stock sorts pay the same factor.
- **Suggested fix:** parse once and build an arithmetic key from the parts.
- **Status:** fixed — one allocation-free char-by-char parse (`isoDateKey`) gives a YYYYMMDD key, also used by `parseISODateParts`; 10k-date sort ~700 ms → ~11 ms; strictness test added (it caught a non-ASCII-digit year in the first version)

### R4-5 — Low — `utcMs` is a dead, lenient helper
- **File:** `src/domain/utils/utils.ts` (`utcMs`)
- **Issue:** no production caller since `be5bd2d`; it is still the `new Date(str)` parse that fix
  removed, so a future `utcMs(b) - utcMs(a)` sort would reopen both the NaN-comparator and the
  export/import disagreement.
- **Suggested fix:** delete it; update the comments/README that cite it.
- **Status:** fixed — removed; comments/README/tests now cite the `new Date(...)` subtraction

### R4-6 — Low — `runtime.optionMenuColors` is never written
- **File:** `src/adapters/ui/stores/runtime.ts` (`optionMenuColors`, `resetOptionsMenuColors`)
- **Issue:** only tests write it; `resetTeleport()` clears an always-empty Map; the doc comment
  describes a feature that no longer exists.
- **Suggested fix:** delete both and the call in `resetTeleport`, plus their tests.
- **Status:** fixed — removed with its tests

### R4-7 — Low — `useMenuHighlight` exports with no consumer
- **File:** `src/adapters/ui/composables/useMenu.ts` (`isHighlighted`, `getHighlightColor`,
  `highlight`, `clearHighlight`); `src/adapters/ui/composables/README.md:44` ("row highlighting")
- **Issue:** DotMenu (the only consumer) uses only `highlightedItems`, `highlightTemporary` and
  `clearAllHighlights`; the README still describes row highlighting, while only the menu
  button's color is highlighted.
- **Suggested fix:** drop the four unused exports and their tests; fix the README line.
- **Status:** fixed — `isHighlighted`/`getHighlightColor` removed, `highlight`/`clearHighlight` internal; tests use the public API; README and doc comment updated

## Suspicions without a concrete failure scenario (not fixed)
- A display-currency change resets both divisors to 1, then writes real rates; CompanyContent's
  divisor watcher may refetch twice (figures end correct; one wasted request).
- `settings.updateSetting`: two overlapping writes of the same value where only the first
  persist fails roll back a value the second saved.
- `fetchDateData`'s search response body (and retried 429/5xx bodies) are never consumed or
  canceled; latent while finanzen.net 403s.
- `transactionManager`: after an `options.timeout` abort, the catch's second `tx.abort()` logs a
  misleading "writes may have been committed"; no production caller passes `timeout`.
- A numeric `cBookDate` in a legacy row now sorts as undated live/export but gets a date on
  import; no write path can store one.
- `alerts.clearAll()` / `cleanup()` have no production caller (defensive API, kept).

## Checked and confirmed correct
- Round-3 fixes: `92c44ca` (`read` errors from our timeout break, caller aborts rethrow, mid-body
  network errors retry; non-ok responses never reach `read`; redirect cache under `response.url`
  intact; the only other `fetchWithRetry` caller uses `.url` only), `47e242e`, `be5bd2d` (all
  three `compareIsoDateDesc` callers now agree with `isValidISODate`/`getBookingYear`/
  `normalizeDate`), `0f215ee` (no caller uses the returned alert id; only `AlertOverlay`
  dismisses, via the store), `ed0d1ff` (no leftover `isHighlighted` consumer), `b21a210`.
- Earlier rounds' fixes re-verified: persistent busy overlays complete, `updateDates` tx,
  generation re-check, `fetchedOrKept`, provider dot-decimal output.
- Single-app-tab guard fail-open paths, storage echo, import rollback, timers/listener cleanup,
  CurrencyInput blur/emit, credit/debit rules, row keys, update dialogs populating before child
  setup, layer boundaries.

## Coverage gaps / caveats
- Static reading only; `test:e2e` not run.
- `i18n-lint.mjs` checks a key built from a template literal or (added after this round) a `+`
  chain exactly only if each non-literal part has a string-literal union type, otherwise only as
  a pattern; a key assembled any other way (`join()`, `replace()`, ...) is not seen.
