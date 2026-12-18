# src/ audit — 2026-12-18, new round 1 (full tree)

## Scope & method
- All 167 `.ts`/`.vue` files under `src/` (plus `style.css`, `vue-shims.d.ts`, the entrypoint
  `.html` files) read in full by 4 parallel read-only subagents, one slice each:
  domain + app/usecases (50 files), adapters/driven + container/context (35),
  ui/components + views (47), ui/stores + composables + entrypoints + plugins + validationAdapter (41).
- Every finding below was then re-checked by hand against the current file content (and, for
  F2, against `node_modules/vuetify/lib/components/VOverlay/VOverlay.js`).
- Locale files: `npm run lint:i18n` passes; de/en key sets identical (`gui.json` 325/325,
  `messages.json` 19/19); 0 placeholder-token mismatches. One *content* mismatch between a
  message and its rule (F10).
- Baseline before fixes: `test:unit` 1003/1003, `test:typescript`, `lint`, `lint:i18n` green.

## Findings

### F1 — High — partly used buy lot discarded below 0.1 shares
- **File:** `src/domain/logic.ts:337` (`getRealizedWinLossByStockId`)
- **Issue:** `if (lot.count < PORTFOLIO.MINIMUM_THRESHOLD) lots.shift()` drops a BUY lot once
  fewer than 0.1 *real* shares remain in it, together with their cost basis. The threshold is
  documented as float residue, but 0.1 shares is not residue.
- **Failure scenario:** Buy 1.05 for 105, Buy 1 for 200, Sell 1 for 150, Sell 1.05 for 315.
  The second sale shows +115; correct FIFO is 315 − (5 + 200) = +110. With three 1.05/1.05/1
  buys and sells of 1/1/1.1, two 0.05 residues are dropped and the last sale shows "cost
  unknown", although `findOversoldSaleIds` (same data) reports no oversell.
- **Suggested fix:** only drop a lot when its remainder is float noise (a tiny epsilon), not at
  the 0.1 threshold.
- **Status:** fixed in `668d81e` — lots are discarded at `PORTFOLIO.FLOAT_EPSILON` (1e-9); 2 regression tests

### F2 — Medium — Esc / scrim click clears the busy guard of 5 dialogs mid-operation
- **Files:** `components/dialogs/DeleteAccountConfirmation.vue:118`, `ImportDatabase.vue:104`,
  `ExportDatabase.vue:71`, `DeleteBookingType.vue:120`, `FadeInStock.vue:101`
- **Issue:** `<v-overlay v-model="isLoading">` is a two-way binding to `useDialogGuards`'
  `isLoading`. The overlay is not `persistent`, so Vuetify's Escape handler and scrim click set
  `isActive = false`, i.e. write `isLoading = false` while the operation still runs. That
  re-enables OK/Cancel and defeats `submitGuard`'s `if (isLoading.value) return` re-entry guard.
  The 8 Add/Update dialogs use `BaseDialogForm`'s one-way `:model-value` and are not affected.
- **Failure scenario:** Delete Account → Esc while the spinner shows → OK again after
  `deleteActiveAccountUsecase` has switched to the next account → that account is deleted
  without confirmation. Import: a second `runImport` of the same file. Export: two downloads.
- **Suggested fix:** one-way `:model-value="isLoading"` in all five.
- **Status:** fixed in `5e79d5b` — one-way `:model-value` in all five, with a comment

### F3 — Medium — every table date one day early west of UTC
- **Files:** `plugins/i18n.ts:46-70` (root cause); shown in `HomeContent.vue`, `ShowDividend.vue`,
  `ShowWinLoss.vue`, `CompanyContent.vue`
- **Issue:** dates are stored as ISO days and turned into UTC-midnight `Date`s (`utcDate`,
  `new Date("YYYY-MM-DD")`), but the `datetimeFormats` set no `timeZone`, so `d()` formats them
  in the system time zone.
- **Failure scenario:** en-US user in America/New_York, booking dated 2024-01-15 → the bookings
  table, dividend and win/loss dialogs and search text show "Jan 14, 2024"; the edit field shows
  the 15th. German users (UTC+1/+2) never see it.
- **Suggested fix:** `timeZone: "UTC"` on every `datetimeFormats` entry (none of them is used for
  a real point-in-time timestamp).
- **Status:** fixed in `bc55c0f` — `timeZone: "UTC"` on all six formats

### F4 — Medium — fetched-dates write-back is a full-record `put` of the RAM copy
- **File:** `composables/useOnlineStockData.ts:300-303`
- **Issue:** fetched meeting/quarter dates are persisted with `repositories.stocks.save(stock)` on
  the whole store item, which is a `put` (upsert).
- **Failure scenario:** a quote refresh resolves while an UpdateStock save or a stock delete is
  in flight → the old RAM copy is written after the user's write → the edit is reverted in the
  DB (visible after reload), or the deleted stock comes back. Millisecond window.
- **Suggested fix:** persist only `cMeetingDay`/`cQuarterDay`/`cAskDates` with a
  read-modify-write in one transaction that skips rows that no longer exist.
- **Status:** fixed in `4c6d0ef` — new `stocks.updateDates(id, dates)` (read-modify-write in one readwrite transaction, returns false for a missing row); composable and `update-quote.md` updated; tests for both

### F5 — Medium — a dates page with the wrong layout counts as "no dates" (latent)
- **File:** `src/adapters/driven/fetchAdapter.ts:239-241`
- **Issue:** fewer than 2 `.table` elements returns `{gm: 0, qf: 0}` as a *successful* lookup,
  breaking the rule in the comment at :186-195 that a failure must return `null`.
- **Failure scenario:** finanzen.net answers 200 with a redesigned or challenge page → the
  consumer overwrites a stored future `cQuarterDay` with 1970-01-01, persists it and throttles
  re-fetching for 7 days. Not live today (finanzen.net 403s, which takes the `null` path).
- **Suggested fix:** `return null` (and arm the `datefail:` backoff) in that branch.
- **Status:** fixed in `0ecc48b` — returns `null` and arms the `datefail:` backoff; regression test

### F6 — Medium → intentional — 0.1-share threshold as oversell tolerance and holding cutoff
- **Files:** `src/domain/logic.ts:171, 345, 412, 505`; `constants/core.ts:333`;
  `views/CompanyContent.vue:90`
- **Issue:** the same 0.1 threshold lets a sale exceed the holding by up to 0.0999 shares without
  being refused, and treats a real holding below 0.1 shares as zero.
- **Failure scenario:** no BUYs, SELL 0.09 for 90 → accepted by all 4 oversell guards and shown
  as +90.00 gain. A holding of 0.05 shares → invested 0, left out of the depot total, no quote
  fetch. `tests/unit/domain/logic.test.ts` ("…fractional dust below the threshold") accepts
  selling 10.1 while holding 10.05.
- **Suggested fix:** a float epsilon for the oversell and cost-unknown checks; keep 0.1 (if at
  all) only as a display cutoff. Changes product behavior, so it waits for a decision.
- **Status:** kept as is by decision (2026-12-18). The 0.1-share tolerance is intended; the
  `PORTFOLIO` doc comment in `constants/core.ts` now says so, so the next audit does not
  re-flag it.

### F7 — Low — goyax last-resort fallback passes raw cell text as the rate
- **Files:** `adapters/driven/fetch/providers/goyax.ts:257-259`;
  `composables/useOnlineStockData.ts:265-267`
- **Issue:** the fallback uses `parts[1].trim()` instead of `extractFirstNumber`, and the consumer
  re-parses the already dot-normalized provider output with locale auto-detection.
- **Failure scenario:** `Geld/Brief) 33,30 / 33,40` → rate `"33,30 / 33,40"` → normalized
  `"33.30 / 33,40"` → auto-detected as German → 3330 instead of 33.30. An empty cell gives `""`,
  which passes the `"0"` guard and writes a price of 0.
- **Suggested fix:** `extractFirstNumber` in the fallback; parse provider output with
  `toNumber(x, {locale: "en"})` in the consumer (every fetcher already promises dot decimals).
- **Status:** fixed in `f7081f3` — both parts; regression test

### F8 — Low — stale page load marks the page fresh after an account switch
- **File:** `composables/useOnlineStockData.ts:315`
- **Issue:** no generation re-check after the `await` that persists dates, before
  `runtime.markStocksPageLoaded(page)`.
- **Failure scenario:** account switched during that await → the new account's page counts as
  fresh → returning to Company skips the load and shows no quotes until paging/refresh.
- **Suggested fix:** re-check `isStocksPageGenerationCurrent` before marking.
- **Status:** fixed in `4c6d0ef` — generation re-check before `markStocksPageLoaded`; regression test

### F9 — Low — holding count printed raw
- **File:** `views/CompanyContent.vue:449`
- **Issue:** `{{ item.mPortfolio }}` — an unrounded float sum, not locale-formatted.
- **Failure scenario:** buys of 1.1 + 2.2 show `3.3000000000000003`; de-DE shows `2.5`, not `2,5`.
- **Suggested fix:** format with `n()` like `ShowWinLoss.vue` does for counts.
- **Status:** fixed in `d197bcf` — `n(item.mPortfolio)`

### F10 — Low — name-length message says 24, the rule enforces 2–32
- **Files:** `_locales/{de,en}/gui.json` `validators.nameRules.length`;
  `validationAdapter.ts:153` (`stringLength(2, 32, …)`)
- **Failure scenario:** a 1-character booking-type name is rejected with "Maximum 24
  characters"; a 25–32-character name is accepted despite it.
- **Suggested fix:** message states the real bounds (2–32).
- **Status:** fixed in `2042a2c` — `nameRules.length` now "2 bis 32 Zeichen" / "2 to 32 characters"; new `symbolRules.length` "Maximal 32 Zeichen" / "Maximum 32 characters" for the symbol field

### F11 — Low — export filename uses the UTC date
- **File:** `composables/useExportDialog.ts:40`
- **Failure scenario:** export at 00:30 CET → file stamped with yesterday's date.
- **Suggested fix:** build the date from local `getFullYear/getMonth/getDate`.
- **Status:** fixed in `7cd4b62` — new domain helper `localIsoDate()`; test

### F12 — Low — backup normalized (deep-cloned) twice per import
- **Files:** `app/usecases/backup/import.ts:109`, `importHelpers.ts:53`
- **Issue:** `normalizeModernBackup` (a `structuredClone` of the whole backup) runs for the
  oversell check and again in `buildModernImportPlan`; near the 64 MB limit that is 2 extra copies.
- **Suggested fix:** normalize once and pass the result in.
- **Status:** fixed in `64b8215` — optional `normalized` input to `buildModernImportPlan`; `import-database.md` updated

### F13 — Low — dead code
- `domain/utils/utils.ts:213` `mean()` has no `src/` caller (a test comment in
  `providerUtils.test.ts` still says `calculateMidQuote` uses it).
- `style.css`: `.nowrap`, `.opacity-on`, `.opacity-off`, `.text-align-center` have no users.
- **Status:** fixed in `367d1ae` — `mean()` and its test removed, stale test comment reworded, 4 CSS rules removed

## Suspicions without a concrete failure scenario (not fixed)
- Migration 30 (`migrator.ts:328`) parses legacy amounts with `Number(x) || 0`, the backup import
  with `toNumber`; no path ever stored string amounts before v30.
- Migration 28 role backfill could duplicate a role in a pre-v28 DB that already had explicit
  roles — the app never wrote any before v28.
- fnet/goyax min/max currency label or date pick-up — markup unknown, fnet is 403'd.
- `appAdapter.ts:454` reseeds curUsd/curEur to 1 before each fetch; needs a concurrent boot-time
  currency change plus a failure.
- Page-number generation key vs explicit `stockIds` on a sorted Company table during update-all;
  self-healing on next refresh.
- `validateBackup` has no upper bound on `cDBVersion`; no newer schema exists.
- Hand-edited backups: `"5"` vs `5` ids, cross-account references — abort cleanly or pass
  existence checks; no corruption found.
- `ShowAccounting.vue` always colors fees/taxes red, even for a net refund.
- UpdateStock on a stock imported without ISIN/symbol needs a valid ISIN before saving (editable,
  so not a lockout).

## Checked and confirmed correct
- IndexedDB lifecycle (connectionManager onblocked/stale onsuccess, transactionManager, migrator
  idempotence, atomic import), repositories' blank-identifier guards, httpCache/httpClient abort
  and TTL handling, provider number-locale pinning — all correct.
- `runtime.clearStocksPages()` `.clear()` is safe since `lastStocksPageGeneration` is a separate
  never-reset counter (the 2026-09-24 regression stays fixed).
- Settings storage listener symmetric with setters and `init()` for all 15 keys.
- `ensureSingleAppTab` fail-open/closed branches match their comments.
- Count fields: `countRules` and `formMapper.toNumber` agree on raw strings; `CurrencyInput`
  disables its rules when disabled; `AccountForm` IBAN rules empty on update.
- `defineExpose`/form-ref unwrapping, dialog re-mount per opening, Update* pre-population sources.
- `calculateInvestByStockId` newest-first walk equals the FIFO remainder.
- No domain/app import of vue, pinia, vue-i18n, vuetify or `@/adapters`.

## Verification
- After the fixes: `test:unit` 1010/1010 (7 new tests), `test:typescript`, `lint`, `lint:i18n`
  green; de/en parity 326/326 keys, 0 placeholder mismatches.

## Coverage gaps / caveats
- Static reading only; `test:e2e` not run, neither for the audit nor for the fixes (F2, F4,
  F10, F12 touch user-facing flows).
- F4 and F8 share one commit: their changes overlap in the same function, test file and doc.
- The subagents read `src/README.md`/`app/usecases/README.md` only partly and went to the code.
- `i18n-lint.mjs` cannot see dynamically-built keys.
