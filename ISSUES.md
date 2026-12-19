# ISSUES — full src/ audit, second pass 2026-12-19

## Scope & method

A report-only audit (nothing fixed in the audit itself; see *Fix status* below), read inline with no subagents, on branch `dev-809` at
`ee1e742`. It follows the first pass of the same day, whose 11 findings were fixed in
`5f8e89c..ee1e742`; that register is in git history (`git show ee1e742:ISSUES.md`).

This pass covered two things:

1. **Every file the first pass listed as a coverage gap**, read line by line: the migrator,
   connection manager, health checker, all of `batchOperations.ts`, the booking-type
   repository, `wstreetIndexes.ts`, `wstreetMaterials.ts`, the plugins (`i18n`, `router`,
   `currencySync`, `themeSync`), the entrypoints (`app.ts`, `options.ts`, `errorHandling.ts`),
   `OptionsIndex.vue`, `InfoBar.vue`, `HeaderBar.vue`, `FooterBar.vue`, `DynamicList.vue`, the
   alerts store, and the alert, browser, storage, task and favicon adapters, plus
   `useExportDialog.ts`.
2. **A fresh review of the first pass's own fixes**, traced through their callers. One of them
   turned out to be incomplete (N1).

Tags: **Verified** means the defect follows from the code cited alone. **Reasoned** means the
failure scenario depends on runtime behavior (browser event timing) that I inferred but did
not run.

## Summary

| # | Severity | Tag | Area | Title |
|---|----------|-----|------|-------|
| N1 | Low | Reasoned | settings | The F8 echo fix does not cover `activeAccountId`, the setting it was meant for |
| N2 | Low | Verified | navigation | The company view stays open for an account without a depot |
| N3 | Low | Verified | options | Adding a currency pair in the options page never reaches the app tab, and the pair is not validated |
| N4 | Info | Verified | market data | wstreet fetches all 25 index and material pages on every boot, whatever is selected |
| N5 | Info | Verified | database | `repairDatabase` is unreachable, and would create dangling stock references if it ran |
| N6 | Info | Verified | logging | `feedbackError` spreads a string `data` payload into one log key per character |
| F3b | Low | Verified | quotes | *(carried over)* Quotes in GBP, CHF, CAD, … are shown unconverted |

## Fix status (2026-12-20)

All seven are fixed, uncommitted at the time of writing. `npm run check` passes (1156/1156 unit
tests). `test:e2e` was not run.

| # | Fix | Tests |
|---|-----|-------|
| N1 | New settings-store methods `expectStorageEcho` / `cancelStorageEcho` register a direct `setStorage` write in the existing pending-echo list (now capped at 8 per key). `SettingsPort` exposes them as optional members, `toSettingsPort` forwards them, and all three `activeAccountId` writers use them: `setActiveAccountIdPersisted`, the import rollback and TitleBar. | settings store (announced echo ignored, cancelled one applied); portAdapters (forwarding; announce-before-write order; cancel + revert on failure) |
| N2 | (Its impact is small: an account created without a depot has no stocks, so the page was an empty list with add-stock / fade-in / update-quotes buttons. An account whose depot was switched off keeps its stocks, and the redirect intentionally hides them too, matching the hidden header link.) AppIndex watches `isInitialized`, `records.isDepot` and the current view, and does `router.replace("/")` when the company view is open for a non-depot account. It is gated on `isInitialized` so a reload on `#/company` does not bounce a depot user before the records load. | none (AppIndex is not mounted in any unit test) |
| N3 | DynamicList refuses a pair that is not two different three-letter codes, then fetches its rate **before** persisting and refuses a pair with no rate. The dead writes to the options page's own `runtime.infoExchanges` (in add and remove) are gone. In the app tab, the new `marketDataTopUp.ts` fetches every selected pair, index and material without a value; AppIndex calls it from a watcher on the three selection lists. New locale keys `components.dynamicList.invalidPair` / `noRate` (de/en). | marketDataTopUp (6 tests) |
| N4 | `fetchIndexDataWstreet` / `fetchMaterialDataWstreet` take an optional `keys` filter. The boot fetch passes `settings.indexes` / `settings.materials`, and the N3 watcher fetches anything selected later. fnet still reads one overview page and ignores `keys`; the top-up writes only the keys it asked for. | wstreetIndexes, wstreetMaterials (`keys` filter, request count) |
| N5 | `removeOrphanedRecords` keeps a stock or booking type that a surviving booking still references; for those two stores the bookings store joins the transaction. `fixIssues` still leaves `invalid_references` alone: its existing comment documents that as deliberate, since the only repair it knows is deleting bookings that hold real amounts. | healthChecker (referenced orphans kept) |
| N6 | `feedbackError` spreads only a plain-object `data` and logs anything else whole under `data`. useMenu passes `{actionType}` / `{actionType, recordId}`. | alertAdapter (string kept whole, confirmed failing without the fix); useMenu expectations updated |
| F3b | `useOnlineStockData` fetches a `${accountCurrency}${quoteCurrency}` rate (via `fetchExchangesData`, so through the HTTP cache) for each quote currency other than USD, EUR and the account's own currency on the page, and divides by it. It is fetched per load, keyed by the full pair, so an account switch cannot reuse a rate for the wrong currency. A currency with no rate keeps the old unconverted fallback and is logged. | useOnlineStockData (CAD/GBP converted, an unquoted NOK left as is; no extra request for USD/EUR) |

### Review of the fix commits (`a193197..3519c41`)

Reviewed as one diff after committing. Five findings, all fixed (uncommitted at the time of writing; 1158/1158 unit tests):

| # | Severity | Fix in | Issue | Fix |
|---|----------|--------|-------|-----|
| R1 | Low | F3b | `fetchExchangesData` settles each code separately, so it returns `[]` on abort instead of throwing. An abort during the new rate fetch did not stop the load, which then wrote GBP/CAD quotes unconverted over values already converted. | `loadOnlineData` throws `AbortError` after that wait if aborted, the same contract `fetchMinRateMaxData` follows. Test confirmed failing without the fix. |
| R2 | Info | N1 | The three new `activeAccountId` writers announced every write, including ones that do not change the value. No echo comes for those, and `updateSetting` deliberately skips them for that reason. | Announce only when the value changes (`previous !== id`, `lastConfirmedAccountId`, the import catch's pre-restore value). Test confirmed failing without the fix. |
| R3 | Info | N3 | DynamicList accepted a new pair if *any* rate came back, including 0. | Requires a finite rate above 0. |
| R4 | Nit | N2/N3 | The commit split left N2's comment above the N3 watcher in AppIndex. | Blocks reordered. |
| R5 | Nit | N6 | `isPlainRecord` was inserted between `normalizedError`'s JSDoc and the function itself. | Moved above that JSDoc. |

---

## Findings

### N1 — The F8 echo fix does not cover `activeAccountId`, the setting it was meant for (Low, Reasoned)

- **Files:** [`/src/adapters/ui/stores/settings.ts`](/src/adapters/ui/stores/settings.ts)
  (`updateSetting`, `addPendingEcho`, `applyStorageChange`);
  the writers that bypass it:
  [`/src/app/usecases/portAdapters.ts`](/src/app/usecases/portAdapters.ts) `setActiveAccountIdPersisted` (line 76),
  [`/src/app/usecases/backup/import.ts`](/src/app/usecases/backup/import.ts) (the catch block's `setStorage` around line 250),
  [`/src/adapters/ui/views/TitleBar.vue`](/src/adapters/ui/views/TitleBar.vue) line 224,
  [`/src/app/usecases/accounts.ts`](/src/app/usecases/accounts.ts) line 242
- **Issue:** Commit `5e0d4f0` made `updateSetting` record each value it writes, so that
  `applyStorageChange` drops a late echo of that write. But **no `activeAccountId` write goes
  through `updateSetting`**. They all call `setStorage` directly, either through
  `setActiveAccountIdPersisted` or inline. The store's own `setActiveAccountId` setter, the
  only path that would record the write, has no caller in `src/`. The fix therefore covers
  the list and per-page settings, but not the import-rollback scenario that the first pass's
  F8 was written for.
- **Failure scenario:** An import sets `activeAccountId` to the backup's first account
  (`setActiveAccountIdPersisted`), then fails. The catch block restores memory to the old id
  and writes it back. If the echo of the first write arrives after memory was restored, it
  differs from memory and is applied. The app briefly points at an account id that the
  rollback removed, and AppIndex's watcher clears the page cache and starts an FX refresh for
  it. The second echo then restores the old id.
- **Fix direction:** Record the write in `setActiveAccountIdPersisted` (it would need an
  `expectEcho`-style hook on the settings port), or route these writers through the store
  setter.

### N2 — The company view stays open for an account without a depot (Low, Verified)

- **Files:** [`/src/adapters/ui/views/HeaderBar.vue`](/src/adapters/ui/views/HeaderBar.vue) line 37
  (`v-if="records.isDepot"` hides only the navigation link);
  [`/src/adapters/ui/plugins/router.ts`](/src/adapters/ui/plugins/router.ts) (no guard on `/company`);
  [`/src/adapters/ui/views/TitleBar.vue`](/src/adapters/ui/views/TitleBar.vue) (account switch)
- **Issue:** The company view is meant for depot accounts: its link is hidden when
  `records.isDepot` is false. But nothing navigates *away* from `/company` when the active
  account stops being a depot. There is no route guard, and no watcher on `isDepot`
  (grep: `router.push`/`replace` appear nowhere in `src/`).
- **Failure scenario:** On the company view, the user switches the account in the title bar
  to one without a depot. The page stays on `/company` and shows that account's stocks (or an
  empty table). The header keeps offering "add stock", "fade in stock" and "update quotes",
  and the depot chip stays visible. A stock can be added to a non-depot account, which has no
  Buy/Sell types, so it can never hold a position. The same state appears after a reload on
  `#/company` with a non-depot account active, since the hash route is restored.
- **Fix direction:** Watch `records.isDepot` (or add a `beforeEnter` guard) and redirect to
  `/` when it is false.

### N3 — Adding a currency pair in the options page never reaches the app tab, and the pair is not validated (Low, Verified)

- **File:** [`/src/adapters/ui/components/DynamicList.vue`](/src/adapters/ui/components/DynamicList.vue) `addItem`
- **Issue:**
  1. After persisting the new pair, `addItem` fetches its rate and writes it into
     `runtime.infoExchanges`. That component only runs on the options page
     (`OptionsIndex.vue`), which has its own Pinia instance (`entrypoints/options.ts`). Nothing
     on the options page reads `infoExchanges`, so the fetched rate is thrown away. The app
     tab receives the new `settings.exchanges` through `storage.onChanged`, but its own
     `infoExchanges` is filled only at boot (`appAdapter.fetchExternalData`). Its InfoBar shows
     the new pair with an empty value until the app is reloaded.
  2. The pair is persisted **before** the fetch, and the fetch result is not used to accept
     or reject it. An arbitrary string such as `"FOO"` is stored, and later boots request it
     every time.
- **Failure scenario:** The user adds `EURCHF` in the options page while the app tab is open.
  The app's info bar gains an "EURCHF" entry with no number. If the user mistypes `EURCHFF`,
  it is saved anyway.
- **Fix direction:** Validate the pair's shape (six letters from known ISO codes) before
  persisting. Make the app tab fetch rates for pairs that appear in `settings.exchanges`
  without a value, for example with a watcher in AppIndex.

### N4 — wstreet fetches all 25 index and material pages on every boot, whatever is selected (Info, Verified)

- **Files:** [`/src/adapters/driven/fetch/providers/wstreetIndexes.ts`](/src/adapters/driven/fetch/providers/wstreetIndexes.ts) line 41,
  [`/src/adapters/driven/fetch/providers/wstreetMaterials.ts`](/src/adapters/driven/fetch/providers/wstreetMaterials.ts) line 38,
  called unconditionally from [`/src/adapters/driven/appAdapter.ts`](/src/adapters/driven/appAdapter.ts) line 671
- **Issue:** Both iterate over **all** of `SETTINGS.INDEXES` (15) and `SETTINGS.MATERIALS`
  (10), not over `settings.indexes` and `settings.materials`. With wstreet, the default
  market-data provider, every app boot makes 25 page requests, even with the defaults (2 + 2
  selected) or with nothing selected. fnet needs only one page per kind, so the cost is
  specific to wstreet.
- **Trade-off:** Fetching everything means a selection change in the options page shows up
  in the app's info bar at once, without a re-fetch. That benefit could be kept by fetching
  the selection at boot and fetching newly selected items on change (the same mechanism N3
  needs).

### N5 — `repairDatabase` is unreachable, and would create dangling stock references if it ran (Info, Verified)

- **File:** [`/src/adapters/driven/database/healthChecker.ts`](/src/adapters/driven/database/healthChecker.ts) `removeOrphanedRecords`, `fixIssues`
- **Issue:** `databaseAdapter.repairDatabase` and `performHealthCheck` have no caller outside
  the database layer, as several comments elsewhere already note. If a caller is added,
  `removeOrphanedRecords(STOCKS)` deletes stocks whose account is missing without checking
  whether any **remaining** booking references them. It also handles only `orphaned_records`
  and silently skips `invalid_references`, then reports `success: true`.
- **Note:** Recorded so that a future "repair database" button does not adopt this as is.

### N6 — `feedbackError` spreads a string `data` payload into one log key per character (Info, Verified)

- **Files:** [`/src/adapters/driven/alertAdapter.ts`](/src/adapters/driven/alertAdapter.ts) `feedbackError`
  (`{...((data as Record<string, unknown>) || {})}`);
  [`/src/adapters/ui/composables/useMenu.ts`](/src/adapters/ui/composables/useMenu.ts) lines 394 and 403 pass `data: actionType`, which is a string
- **Issue:** Spreading a string produces `{0: "d", 1: "e", 2: "l", …}`, so the log entry for a
  failed row action is unreadable. Logging only; the user-facing alert is unaffected.
- **Fix direction:** Pass `{data: {actionType}}`, or have `feedbackError` wrap non-object
  `data` as `{data}`.

### F3b — Quotes in GBP, CHF, CAD, … are shown unconverted (Low, Verified, carried over)

- **File:** [`/src/adapters/ui/composables/useOnlineStockData.ts`](/src/adapters/ui/composables/useOnlineStockData.ts) lines 273–281
- **Issue:** Open from the first pass. `945c9eb` stopped non-US dollar quotes from being
  converted with the USD rate, but any quote currency other than USD/EUR still gets divisor 1.
  It is shown as the same number in the account's currency. A real fix needs an FX rate for
  each such currency (source, refresh, divisor plumbing), which is a design decision.

---

## Review of the first pass's fixes

| Fix | Result |
|-----|--------|
| F1 fnet zero side (`5f8e89c`) | Correct. One usable side is returned as is; both zero → `DEFAULT_VALUE` → the fetcher rejects. |
| F11 fnet range currency (`f004e43`) | Correct. The currency is detected before the range is filtered; the old EUR behavior is unchanged. |
| F3 `detectCurrency` (`945c9eb`) | Correct for its scope. `DOLLAR_CURRENCIES` is defined later in the module but read only at call time. The rest of F3 is still open (F3b). |
| F2 goyax label (`b8283d1`) | Correct. "Jahreshoch" still does not match `\bjahr\b`, as before; that is an unchanged limitation, not a regression. |
| F4 bookings order (`225d034`) | Correct. `insertSorted` is used only for session adds (`prepend = true`). Bulk loads append and are sorted once. An update moves a row only when its date changed. |
| F5 import ids (`e15f30e`) | Correct. Rejected in `validateDataIntegrity`, which runs before the wipe confirmation. |
| F6 IBAN table (`9b75ff6`) | Correct. 89 entries, and every existing length was unchanged. |
| F7 booking-type role (`1352487`) | Correct. `BookingTypeForm.onSelect` copies `cRole` from the stored item (line 48), so a normal rename sends the unchanged role and passes. |
| F8 settings echo (`5e0d4f0`) | **Incomplete**, see N1. Correct for writers that use `updateSetting`. |
| F9 length rule (`10f2bb0`) | Correct. Measures the same normalized form `normalizeBookingTypeName` stores. |
| F10 accounting (`8b95b92`) | Correct. `calculateSumFees`/`calculateSumTaxes` negate the signed fields, so a cost is negative. |

## Checked and found correct

- **Migrator:** the v30 credit/debit collapse uses `debit − credit`, which matches
  `formMapper`'s `feeDebit − feeCredit`. The v28 role backfill keeps one Buy/Sell/Dividend per
  account in cursor (`cID`) order. A failing `cursor.update` is not `preventDefault`ed, so it
  aborts the whole version-change transaction (fail-safe).
- **Connection manager:** `onblocked` marks the attempt abandoned, and a late `onsuccess`
  closes the handle instead of installing it. `onversionchange` closes and clears the
  connection, and `app.ts` shows a sticky notice.
- **Batch operations:** `executeAtomic` runs every descriptor in one readwrite transaction.
  The builder only drops operations that were actually executed, so operations queued during
  `execute` survive.
- **Bootstrap:** `ensureSingleAppTab` runs before mount, and a failure renders a localized
  fallback with a Retry button. The options entry loads settings itself, because it never
  runs the app bootstrap.
- **`getUserLocale`:** an unusual language tag falls back to `en-US`. The locale is fixed
  for the session, so the setup-time rule messages cannot go stale.
- **Browser adapter downloads:** the blob URL is revoked on a terminal state, on `pagehide`,
  or after the lifetime timer. A terminal event that arrives before the id is known is
  handled.
- **Alerts:** rate limiting, sticky de-duplication, and the "confirmation already open"
  rejection.
- **InfoBar:** material prices are divided by `curUsd`, which is 1 on a USD account, so the
  conversion is right in both account currencies.
- **`useExportDialog`:** the filename is rebuilt at click time; the preview refreshes every
  60 s and its timer is cleared on unmount.

## Coverage gaps

- Not re-read this pass, because the first pass covered them and they have not changed
  since: the domain logic, usecases, stores, composables and dialogs listed in the first
  register. `vuetify.ts` (icon/theme tables), `components.ts`, `CheckboxGrid.vue`,
  `AlertOverlay.vue`, `DotMenu.vue`, `MenuItem.vue` and the selector components were only
  skimmed.
- N1 depends on the relative timing of `storage.local.set` resolution and `onChanged`
  delivery, which was not reproduced.
