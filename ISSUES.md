# Audit 2026-12-19 — round 6

## Scope & method

Full `src/` tree, read by four parallel subagents (one slice each, every file
read in full, report-only), then every reported finding re-verified against the
current code before being listed here:

- A: `src/domain/**` + `src/app/**` (48 files)
- B: `src/adapters/driven/**` + `container.ts` / `containerBackground.ts` / `context.ts` (35 files)
- C: `src/adapters/ui/components/**` + `src/adapters/ui/composables/**` (49 files)
- D: `src/adapters/ui/stores/**`, `views/**`, `entrypoints/**`, `plugins/**`,
  `validationAdapter.ts`, `style.css` (33 files)

Each slice was pointed at the round-5 fixes (last ~12 commits) to look for
asymmetries they introduced. Slice C came back with no confirmed findings.

Locale files: `npm run lint:i18n` passes; `de`/`en` key sets identical
(gui.json 329, messages.json 19); zero placeholder mismatches.

## Findings

### M1 — Medium: changing page or sort during the initial quote sweep cancels the other pages' load
- **File:** `src/adapters/ui/views/CompanyContent.vue:47` (`startOnlineLoad`),
  used by `onBeforeMount`'s `loadRequiredPages` sweep, `onCurrentItems` and the
  `[curUsd, curEur]` watcher
- **Issue:** all three share one `AbortController`; any later
  `update:current-items` emit aborts the whole mount sweep (the AbortError is
  swallowed) and only the rows now on screen are fetched again.
- **Failure scenario:** holdings on pages 1–4; open /company and click page 2
  (or sort) before the sweep finishes: pages 3–4 never get quotes, and the
  depot chip silently sums only pages 1–2 until each page is visited.
- **Suggested fix:** give the mount sweep its own controller, so visible-row
  fetches only cancel each other; abort both on unmount.
- **Status:** fixed

### M2 — Medium: the mount sweep starts at the remembered page, skipping earlier holding pages
- **File:** `src/adapters/ui/views/CompanyContent.vue:399`
  (`loadRequiredPages(runtime.stocksPage, signal)`)
- **Issue:** `runtime.stocksPage` outlives the view; after `records.init`
  (account switch, import, reset) every stock's `mValue` is 0 again, but the
  sweep only covers pages `stocksPage..n`.
- **Failure scenario:** on /company go to page 2, go Home, switch account
  (≥ 2 pages), return: page 1 — the largest holdings, `portfolio.active` sorts
  by holding size — is never quoted; the depot chip shows only the smaller
  positions.
- **Suggested fix:** sweep from page 1, skipping pages that are still fresh
  (`loadOnlineData` itself never skips a fresh page).
- **Status:** fixed

### M3 — Medium: editing a stock's ISIN keeps the old security's quote
- **File:** `src/adapters/ui/stores/stocks.ts:111` (`update` re-attaches
  `mValue`/`mMin`/`mMax`), `src/adapters/ui/components/dialogs/UpdateStock.vue:94`
- **Issue:** the row id is unchanged, so `onCurrentItems` does not refetch, and
  `clearStocksPages()` doesn't repaint rows already on screen.
- **Failure scenario:** correct a mistyped ISIN via Update stock: the row keeps
  the previous security's price/range; win/loss and the depot chip are
  computed from it until the user pages or re-sorts.
- **Suggested fix:** drop the quote fields in `stocks.update` when `cISIN`
  changed, and refresh that one stock after the save, as `AddStock` does.
- **Status:** fixed

### L1 — Low: a failed FX refresh's second page-cache clear discards the watcher's re-fetch
- **File:** `src/adapters/driven/appAdapter.ts:595` (with the first clear at `:577`)
- **Issue:** round 5's M1 fix clears the page cache after applying the result
  unconditionally. If the rate fetch fails, the divisors stay at the reset
  value 1, so the clear wipes the generation of the fetch the
  `[curUsd, curEur]` watcher started after the reset, and nothing re-fires.
- **Failure scenario:** on /company, change the quote provider (or switch
  accounts) while fx-rate.net fails: the visible rows keep the old
  provider's quotes with the old divisor (or stay blank) until paged. The
  degraded banner does show.
- **Suggested fix:** clear after applying only when a divisor actually changed.
- **Status:** fixed

### L2 — Low: enabling "depot" on an account can create a same-named second booking type
- **File:** `src/app/usecases/accounts.ts:69` (`createDefaultBookingTypes`)
- **Issue:** defaults are skipped by role only; every other create/rename path
  refuses a case-insensitive duplicate name (`isDuplicateBookingTypeName`).
- **Failure scenario:** a non-depot account with a manual `other`-role type
  "Dividende"; edit the account and enable depot: a second "Dividende"
  (role dividend) is saved. ShowAccounting shows two indistinguishable rows,
  and neither type can be saved unchanged in UpdateBookingType (duplicate).
- **Suggested fix:** when a default name collides, save the new type under a
  non-colliding name ("Dividende (2)"). Re-roling the user's existing type was
  rejected: its existing bookings would become dividend/buy/sell bookings and
  could violate that role's invariants.
- **Status:** fixed

## Checked and confirmed correct

- Round-5 fixes: `acceptUnchanged` on StockForm/AccountForm (stored values are
  normalized the same way the form loads them), `getStatus` empty-list,
  `validateBackup` newer-version rejection, `addBookingTypeUsecase` role guard,
  `updateAccountUsecase` active-account gate, CompanyContent `hasQuote` on the
  win/loss cell (the only cell that lacked it).
- `calculateRealizedWinLoss`: consistent with `getRealizedWinLossByStockId` and
  `calculateInvestByStockId`'s FIFO; ShowAccounting row ids can't collide.
- Oversell guard on add/update/delete incl. moving a booking to another stock
  or a non-stock role.
- Connection manager stale `onerror` of an abandoned blocked open request —
  cannot clear a later live `db` (open requests settle in order).
- Vuetify pitfalls: `countRules` accepts numeric strings, `CurrencyInput` drops
  rules when disabled, every busy overlay is `persistent`.
- `useOnlineStockData` write-back by the same ISIN-filtered list; dialog
  guards fail closed; `:key` uniqueness in DotMenu/ContentCard/CheckboxGrid/
  DynamicList/ShowAccounting.

## Unconfirmed / not fixed (no concrete reachable failure)

- `updateBookingTypeUsecase` accepts a role change buy/sell/dividend → other
  without an oversell check; BookingTypeForm has no role control.
- Import uppercases `cISIN`/`cSymbol`: two legacy same-account stocks differing
  only in case would hit `stocks_uk3`/`uk4` and roll back with a generic error.
- `checkDuplicateBookingTypeRoles` keys on raw `cAccountNumberID` — mixed
  string/number ids in a hand-edited backup only.
- `fetchExchangesData` `data-rate` regex would cut a thousands-grouped rate
  ("17,432.5") — no such rendering observed.
- `transactionManager.waitForCompletion` rejects with a null `tx.error` while a
  request error bubbles — diagnostics only, still wrapped as TRANSACTION_FAILED.
- Provider "none" → real provider, or a failed FX refresh, while on /company:
  only the visible rows are refetched; other holding pages keep no/old-divisor
  quotes in the depot total (banner shows for the failure case).
- `settings.applyStorageChange` echo of an earlier write briefly reverting a
  later one — timing not demonstrated.
- After a sort during the mount sweep, the visible-row refresh bumps the same
  page number's generation, discarding the sweep's (default-order) page; rows
  that moved off-screen stay unquoted until visited — inherent to the
  page-number-keyed generation, not changed by M1's fix.
- `MenuItem.vue:44` uses class `menu-item`, defined nowhere — an unused hook
  with no visible effect.
- `AddStock.vue`'s comment says `res.page` is the page the stock lands on; it is
  the viewed page. Harmless (the refresh names the stock by id).
- Dialog titles (`defineExpose({title: t(...)})`) and ShowAccounting year labels
  don't follow a locale switch while the dialog is open — cosmetic.
- Everything on round 5's "Unconfirmed" list still applies unchanged.

## Coverage gaps / caveats

- Static reading, then fixes verified with the unit gate (1056/1056,
  `test:typescript`, `lint`, `lint:i18n`). L1, M3 and L2 have new regression
  tests; L1's was confirmed to fail without the fix.
- M1/M2 (`CompanyContent.vue`) and M3's `UpdateStock.vue` refresh have no unit
  test — no CompanyContent/UpdateStock component test exists to extend.
- `test:e2e` not run (standing preference: not during audit rounds), although
  M1–M3 touch the /company flow.
