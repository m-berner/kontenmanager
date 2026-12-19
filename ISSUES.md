# Audit 2026-12-19 — round 5

## Scope & method

Full `src/` tree, read by four parallel subagents (one slice each, every file
read in full, report-only), then every reported finding re-verified against the
current code before being listed here:

- A: `src/domain/**` + `src/app/**` (47 files)
- B: `src/adapters/driven/**` + `container.ts` / `containerBackground.ts` / `context.ts` (34 files)
- C: `src/adapters/ui/components/**` + `src/adapters/ui/composables/**` (49 files)
- D: `src/adapters/ui/stores/**`, `views/**`, `entrypoints/**`, `plugins/**`,
  `validationAdapter.ts`, `style.css` (41 files)

Locale files: `npm run lint:i18n` passes; `de`/`en` key sets identical
(gui.json 328, messages.json 19); zero placeholder mismatches.

## Findings

### M1 — Medium: an FX refresh discards the visible rows' re-fetch
- **File:** `src/adapters/ui/views/AppIndex.vue:153` (`refreshRates`),
  `src/adapters/ui/views/CompanyContent.vue:351` (`[curUsd, curEur]` watcher),
  `src/adapters/ui/stores/runtime.ts:176` (`clearStocksPages`)
- **Issue:** `applyBaseExchangeResult` writes the divisors synchronously; Vue's
  pre-flush runs the CompanyContent watcher before `refreshRates`' `await`
  resumes; its `loadOnlineData` bumps the page generation; then `refreshRates`
  calls `clearStocksPages()`, which wipes the generation map, so the watcher's
  fetch is discarded on arrival and nothing re-triggers.
- **Failure scenario:** on /company, switch to an account with the other
  currency (or change the quote provider): the visible rows keep quotes
  converted with the previous divisors (or stay blank) until the user pages
  or re-sorts.
- **Suggested fix:** clear the page cache inside `refreshExchangeRates` in the
  same synchronous step that writes the divisors (after the reset to 1, and
  after applying the result), so the watcher's fetch starts after the clear;
  drop the post-await clear in `AppIndex`.
- **Status:** fixed (also clears on the provider-"none" and no-currency
  returns, which the caller used to cover)

### M2 — Medium: a held stock without a quote shows its whole investment as a loss
- **File:** `src/adapters/ui/views/CompanyContent.vue:474`; `src/adapters/ui/stores/portfolio.ts:47`
- **Issue:** `mChange = (mValue ?? 0) * mPortfolio - mInvest`; `mValue` is 0
  until a quote lands, and the win/loss cell is guarded only by
  `hasPortfolio()`, not `hasQuote()` (unlike the price/min/max cells).
- **Failure scenario:** quote service "none", or a provider failing for an
  ISIN: every holding shows "−<invest> €" in red with a "−100 %" tooltip.
- **Suggested fix:** also require `hasQuote(item.mValue)` on the cell.
- **Status:** fixed (cell left empty until a quote lands; `sumDepot` still
  counts a quote-less holding as 0 — unchanged, noted)

### L1 — Low: "data unavailable" banner when an info list is configured empty
- **File:** `src/adapters/driven/appAdapter.ts:853` (`getStatus`)
- **Issue:** `exchanges`/`indexes`/`materials` are "ok" only when
  `runtime.info*` is non-empty; a user who removed every entry from one of
  those lists in Options gets a permanent degraded banner for it.
- **Failure scenario:** remove "EURUSD" from the exchange list, reload: all
  rates fetch fine, the banner says exchange data is unavailable.
- **Suggested fix:** treat an empty configured list as ok.
- **Status:** fixed

### L2 — Low: import accepts a backup from a newer schema version
- **File:** `src/domain/importExport/validator.ts:49`
- **Issue:** only `cDBVersion < MIN_SUPPORTED_VERSION` is rejected; a backup
  written by a later build is normalized through this build's field whitelist,
  silently dropping unknown fields after the user confirmed the wipe.
- **Suggested fix:** reject `cDBVersion > INDEXED_DB.CURRENT_VERSION`.
- **Status:** fixed

### L3 — Low: edit dialogs can't save a record whose stored ISIN/symbol/SWIFT is blank or invalid
- **File:** `src/adapters/ui/components/dialogs/forms/StockForm.vue:101,119`,
  `src/adapters/ui/components/dialogs/forms/AccountForm.vue:167`
- **Issue:** the update path enforces required + format on fields that import
  and the repositories legitimately allow blank (stock ISIN/symbol) or store
  unchecked (`cSwift`).
- **Failure scenario:** an imported stock without an ISIN: "Edit stock" to tick
  "first page" fails validation until an ISIN is invented.
- **Suggested fix:** on the update path, accept the value the record was loaded
  with.
- **Status:** fixed

### L4 — Low (not reachable today): `updateAccountUsecase` adds new default types to the active account's store for any account
- **File:** `src/app/usecases/accounts.ts:302`
- **Issue:** the role lookup works for any account, but the created types are
  pushed into `records.bookingTypes`, which holds only the active account's.
  `UpdateAccount.vue` edits only the active account, so unreachable today.
- **Suggested fix:** add to the store only for the active account.
- **Status:** fixed

### L5 — Low (not reachable today): `addBookingTypeUsecase` has no role-uniqueness guard
- **File:** `src/app/usecases/bookingTypes.ts:22`
- **Issue:** update refuses a second buy/sell/dividend type per account
  (`roleConflict`); add persists any `cRole`. The add form always seeds
  `role: other`, so unreachable today.
- **Suggested fix:** same `findByAccount` role check as update.
- **Status:** fixed

## Checked and confirmed correct

- `calculateRealizedWinLoss` / ShowAccounting gain-loss row (new this round):
  per-sale FIFO sum, sale-year attribution incl. `UNDATED_YEAR`, null-cost
  sales skipped, cleared year select = all years, no id collisions.
- FIFO consistency between `calculateInvestByStockId` and the realized walk;
  oversell guard on add/update/delete/export/import.
- IndexedDB connection lifecycle, transaction manager, migrator v27–v30,
  repositories' blank-identifier stripping, http cache/client retries.
- Alerts store queue/timers/confirm, runtime generation counter (a3c88ab fix
  holds), settings rollback, TitleBar account-switch guards, single-tab guard.
- Currency conversion direction (InfoBar, useOnlineStockData), currencySync.
- submitGuard fail-closed validation, re-entry guard, dialog busy overlays.
- Every CSS class used in code is defined in `style.css`.

## Unconfirmed / not fixed (no concrete reachable failure)

- fnet date parsing of an `"(e)"` suffix and fnet index title containment —
  moot while finanzen.net returns 403.
- goyax `extractLastNumber` taking a trailing date as a price — needs live markup.
- migrator `backfillBookingTypeRoles` collision with a later explicit role —
  needs a pre-v28 DB that already had some `cRole` values.
- `writeBufferToFile` reporting a canceled "Save as" as an error — Firefox
  rejection behavior not verified.
- Legacy (pre-v30) tax/fee field names skip the import sign/numeric checks —
  only for hand-edited legacy backups.
- `detectNumberFormat("0,12345")` → 12345 — no current auto-detect caller
  passes comma strings.
- Legacy role guess by cID 1/2/3 for backups without `cRole` — left alone per
  the standing decision not to re-touch import role invariants.

## Coverage gaps / caveats

- Static reading only; `test:e2e` not run this pass.
- `i18n-lint.mjs` sees template-literal/concatenated keys exactly only when
  every non-literal part has a string-literal union type; keys built with
  `join()`/`replace()` are not seen.
