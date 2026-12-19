# ISSUES — full src/ audit 2026-12-19

## Scope & method

A full deep read of `src/`, done inline with no subagents, on branch `dev-809` at `4508eea`.
**Report-only: nothing was fixed.** No tests were run, `test:e2e` included. Every finding is
tagged:

- **Verified**: the defect follows directly from the code quoted, with no assumptions about
  runtime state.
- **Reasoned**: the failure scenario depends on runtime behavior (a browser API, Vuetify, a
  remote page's markup) that I inferred but did not run.

Read in full: `domain/` (logic, validation, rules, utils, url, formMapper, importExport
validator, duplicates, referentialIntegrity), `app/usecases/` (accounts, bookings, stocks,
bookingTypes, backup import/export and their helpers), the driven adapters (database adapter,
transaction manager, base/stock/account/booking repositories, fetch adapter, http client and
cache, provider utils, all six quote providers, import/export adapter), the UI stores
(runtime, portfolio, stocks, bookings, settings, recordsHub, accounts, bookingTypes,
accounting), composables (companyQuoteLoader, holdingSweep, stockQuoteRefresh,
useOnlineStockData, useImportDialog, useMenu, useHeaderBarActions, bookingSearch,
useKeyboardShortcuts, currencyParsing), views (AppIndex, HomeContent, CompanyContent,
TitleBar), the booking, stock, account and booking-type dialogs and forms, ShowAccounting,
ShowWinLoss, ShowDividend, FadeInStock, the single-tab guard and the background entrypoint.

Not read line by line (see the coverage gaps at the end): the migrator, connection manager and
health checker, batchOperations past line 140, the theme, i18n and router plugins, the
options page, the footer bar and info bar views, and the alert, favicon and task adapters.

## Summary

| # | Severity | Tag | Area | Title |
|---|----------|-----|------|-------|
| F1 | Low | Verified | quotes/fnet | Zero bid or ask side halves the fnet quote |
| F2 | Low | Reasoned | quotes/goyax | A "52" anywhere in a row marks it as the 52-week range |
| F3 | Low | Verified | quotes | Every `$` currency is treated as USD; other currencies go unconverted |
| F4 | Low | Verified | bookings list | Bookings list order drifts from date order |
| F5 | Low | Verified | import | Backup import accepts non-positive or non-numeric record ids |
| F6 | Low | Verified | validation | Valid IBANs from SEPA member Vatican City and other registry countries are rejected |
| F7 | Low | Verified | usecases | `updateBookingTypeUsecase` lets a Buy/Sell/Dividend type be re-roled with no oversell or resolvability guard |
| F8 | Low | Reasoned | settings | A stale echo from `storage.onChanged` can briefly revert a newer setting |
| F9 | Info | Verified | validation | Name length rule ignores whitespace; the counter does not |
| F10 | Info | Verified | accounting | Accounting year dropdown is unsorted; fees and taxes are always red |
| F11 | Info | Verified | fnet | fnet drops non-EUR 52-week ranges |

## Fix status (2026-12-19)

All 11 findings were worked on in the same session. `npm run check` passes: lint, i18n
lint, vue-tsc, and 1139/1139 unit tests (20 of them new). `test:e2e` was not run.

| # | Status | What changed |
|---|--------|--------------|
| F1 | FIXED | `extractFnetMean` drops non-positive sides before averaging. Test added. |
| F2 | FIXED | `isYearish` accepts "52" only as a "52 W…" label (`/\b52[\s-]*w/`). The test fails on the old code. |
| F3 | PARTLY FIXED | `detectCurrency` now uses `parseCurrency`'s ordering (US$ → non-US dollars → bare `$`), so CAD/AUD/HKD/SGD/NZD are no longer converted with the USD rate. **Still open:** GBP, CHF and the other dollar currencies are shown unconverted. Converting them needs an FX-rate source for each currency, which is a design decision. |
| F4 | FIXED | New `compareBookingsNewestFirst` (`domain/utils/utils.ts`), used by `initializeRecords` and the FIFO sort. The bookings store inserts a session add at its date position and moves a row when an update changes its date. Tests added. |
| F5 | FIXED | `validateDataIntegrity` rejects ids that are present but not positive integers, before the wipe confirmation. Tests added. |
| F6 | FIXED | The IBAN table now has all 89 registry countries. Lengths came from the Wikipedia IBAN table and were cross-checked: all 71 existing entries matched it. Tests use VA and RU. |
| F7 | FIXED | `updateBookingTypeUsecase` returns a new `roleProtected` status when a stored type's role would change. UpdateBookingType shows the new message `updateBookingType.messages.roleProtected` (de and en). Tests added. |
| F8 | FIXED | `updateSetting` records each value it writes, and `applyStorageChange` consumes a matching late echo instead of applying it. No-op and failed writes are not recorded. The test fails on the old code. |
| F9 | FIXED | `stringLength` measures the stored form: trimmed, with inner whitespace collapsed. The test was updated. The locale point turned out to be a non-issue: the locale is set once at startup (`plugins/i18n.ts:160`) and never changes at runtime. |
| F10 | FIXED, no test | Years are sorted newest first. Fees and taxes are colored by sign; I checked the convention: `calculateSumFees` negates `cFee`, so a cost is negative. No unit test, because no dialog is mounted anywhere in the unit tests. |
| F11 | FIXED | The fnet range is read in the stock's own detected currency, and a range in any other currency still yields 0. Tests added. |

---

## Findings

### F1 — Zero bid or ask side halves the fnet quote (Low, Verified)

- **File:** [`/src/adapters/driven/fetch/providers/fnet.ts`](/src/adapters/driven/fetch/providers/fnet.ts) `extractFnetMean`, line 50
- **Issue:** The function averages every number in the bid/ask string, zeros included.
  `providerUtils.calculateMidQuote` was already fixed for this case: it ignores a non-positive
  side. fnet still has its own copy of the averaging code, and that copy was not fixed.
- **Failure scenario:** fnet shows `"0,00 / 100,00 EUR"`, which happens pre-market or when no
  bid is quoted. The extracted rate is `50`, so the stock shows half its price. Depot value,
  `mChange` and the win/loss column for that stock are all off by the same factor until the
  next refresh. fnet is opt-in only (Akamai blocks it by default), so few users hit this.
- **Fix direction:** Use `calculateMidQuote`, or filter `values` to `> 0` before averaging.

### F2 — A "52" anywhere in a row marks it as the 52-week range (Low, Reasoned)

- **File:** [`/src/adapters/driven/fetch/providers/goyax.ts`](/src/adapters/driven/fetch/providers/goyax.ts) `extractGoyaxMinMax`, line 86
- **Issue:** `isYearish = /\b(52|jahr|1\s*j)\b/i` matches the standalone number `52`
  anywhere in the row text, not only the label "52 Wochen". A day-range row whose value
  contains `52` as its own token passes the check. Examples: `"Tageshoch 52,30"` (`,` is a
  word boundary) or `"Tief / Hoch 48,10 / 52"`.
- **Failure scenario:** A stock trading around 52 € has a goyax day-range row such as
  `"Tagesspanne 51,80 - 52,40"`. If that row comes before the real 52-week row, the day
  low/high are stored as `mMin`/`mMax`. The company card then shows a misleading
  52-week range.
- **Fix direction:** Match against the label cell only, or use `/\b52\s*W/i`.

### F3 — Every `$` currency is treated as USD; other currencies go unconverted (Low, Verified)

- **Files:** [`/src/adapters/driven/fetch/providerUtils.ts`](/src/adapters/driven/fetch/providerUtils.ts)
  `detectCurrency`, line 88–89, used by wstreet, goyax, fnet and ard;
  [`/src/adapters/ui/composables/useOnlineStockData.ts`](/src/adapters/ui/composables/useOnlineStockData.ts)
  lines 273–281
- **Issue:**
  1. `detectCurrency` returns `"USD"` for any string that contains `$`, so `CA$`, `A$`,
     `HK$`, `S$` and `NZ$` all become USD. The sibling `parseCurrency`, which only acheck
     uses, already separates them with an ordered pattern list.
  2. In `useOnlineStockData`, the divisor falls back to `1` for any currency other than
     USD or EUR. A GBP, CHF or CAD quote is shown unconverted, under the account's own
     currency symbol.
- **Failure scenario:** A Canadian stock quoted as `"CA$ 45,00"` on a EUR account is divided
  by the USD rate, which gives the wrong price. A London quote in GBp or GBP is shown as the
  same number of euros. Depot totals inherit the error.
- **Note:** Point 2 is documented as a known limitation in `providerUtils`. It is listed here
  because point 1 makes it worse: the quote gets a confidently wrong conversion instead of
  none.

### F4 — Bookings list order drifts from date order (Low, Verified)

- **Files:** [`/src/app/usecases/bookings.ts`](/src/app/usecases/bookings.ts) line 139
  (`add(..., true)` prepends), line 193 (`update` keeps the row in place);
  [`/src/domain/logic.ts`](/src/domain/logic.ts) lines 716–719 (`initializeRecords` sort);
  [`/src/adapters/ui/views/HomeContent.vue`](/src/adapters/ui/views/HomeContent.vue)
  (table has no sortable headers, so it renders the store's order)
- **Issue:** The table relies on the store's order, but three code paths keep that order in
  different ways:
  1. A new booking is always prepended, whatever its date.
  2. An edited booking keeps its position after its date changes.
  3. On load the bookings are sorted by date only, with no `cID` tie-break. Same-day
     bookings come out in IndexedDB key order, which differs from the session order
     where the newest is on top. `calculateInvestByStockId` (line 193) does use `cID`
     as a tie-break, so the two sorts disagree.
- **Failure scenario:** A user back-fills a booking dated last year. It appears at the top
  of the list, above this month's bookings, until the next reload moves it. Two bookings on
  the same day swap places after a reload.
- **Fix direction:** Insert at the date-sorted position (or re-sort after add/update), and
  add `|| b.cID - a.cID` to the `initializeRecords` comparator.

### F5 — Backup import accepts non-positive or non-numeric record ids (Low, Verified)

- **File:** [`/src/domain/importExport/validator.ts`](/src/domain/importExport/validator.ts)
  `checkUndefinedIds` (line 251, which uses `countUndefinedIds` at line 301),
  `checkDuplicateIds` (line 220, which uses `collectDefinedIds` at line 282)
- **Issue:** The only id check is `undefined`/`null`. An id of `0`, `-3`, `1.5` or `"7"`
  passes. The duplicate check compares the raw values, so `"1"` and `1` are not treated as
  duplicates.
- **Failure scenario:** The backup is hand-edited or comes from a third-party tool.
  - A stock with `cID: 0` gets imported. It collides with the in-memory placeholder stock
    (id 0) and is filtered out of `portfolio.active` (`cID > 0`), so its bookings count
    toward nothing visible.
  - A booking with `cID: 0` can be imported, but every later edit goes through `save`'s
    `cID > 0` branch as an *add*. That creates a duplicate record.
  - A string id such as `"abc"` reaches IndexedDB as a key the store cannot use and fails
    with an opaque `DataError`. That happens only after the user has confirmed the
    destructive wipe. The atomic rollback keeps the old data, but the error message does
    not name the bad record.
- **Note:** Per the standing preference, do not import invalid rows and report them
  afterwards. This should be a pre-confirmation rejection: `Number.isInteger(id) && id > 0`.

### F6 — Valid IBANs from SEPA member Vatican City and other registry countries are rejected (Low, Verified)

- **File:** [`/src/domain/validation/rules.ts`](/src/domain/validation/rules.ts) `IBAN_LENGTH_CODES`
- **Issue:** The country table is missing countries from the SWIFT IBAN registry. These
  include **VA** (Vatican City, 22, a SEPA member since 2019), plus BI, DJ, FK, HN, IQ, LY,
  MN, NI, OM, RU, SC, SD, SO, ST, SV, TL and YE. `validateIBAN` returns
  `INVALID_COUNTRY` for all of them.
- **Failure scenario:** A user with a Vatican bank account (for example IOR) cannot create
  the account at all. The IBAN field stays invalid, and OK does nothing.
- **Note:** The lengths for the missing countries should be copied from the current SWIFT
  registry rather than from memory.

### F7 — `updateBookingTypeUsecase` lets a Buy/Sell/Dividend type be re-roled with no oversell or resolvability guard (Low, Verified)

- **File:** [`/src/app/usecases/bookingTypes.ts`](/src/app/usecases/bookingTypes.ts) lines 114–160
- **Issue:** `deleteBookingTypeUsecase` refuses to delete a role-bearing type
  (`roleProtected`, line 104). The update usecase only checks that the *new* role is unique
  (line 137). It accepts a change **away** from Buy/Sell/Dividend to `OTHER`, and the move
  from `OTHER` back to a role, with no checks:
  - nothing stops an account from ending up with no Buy type, which is the same state
    the delete guard prevents;
  - there is no `findOversoldStocks` check, unlike save, delete, import and export.
- **Failure scenario:** Re-roling an account's Buy type to OTHER drops every buy from the
  holdings. All later sells now look oversold. Holdings show negative or zero, and **export
  then refuses** (findOversoldStocks), so the user can no longer back up the account.
- **Reachability:** The UI cannot do this today: `BookingTypeForm` has no role control, and
  `UpdateBookingType` copies `cRole` from the stored item. So this is a defense-in-depth gap
  in the usecase contract, not a live user path.

### F8 — A stale echo from `storage.onChanged` can briefly revert a newer setting (Low, Reasoned)

- **File:** [`/src/adapters/ui/stores/settings.ts`](/src/adapters/ui/stores/settings.ts) `applyStorageChange`, lines 237–252
- **Issue:** The self-echo filter compares the echoed value with the *current* in-memory
  value. Suppose two writes to the same key happen within one event-loop turn. Examples are
  a fast double change of `stocksPerPage`, or `activeAccountId` being set and then reverted
  on the import/account-switch error path. The echo of write A arrives when memory already
  holds B. A ≠ B, so A is applied, then the echo of B restores B.
- **Failure scenario:** For `activeAccountId`, AppIndex's watcher fires twice more than it
  should: `clearStocksPages` runs and an FX refresh starts for the transient value. For
  array settings, the UI flickers. No state is lost permanently, because the last echo
  wins, but the extra side effects run.
- **Fix direction:** Compare against `change.oldValue` as well. Or keep a per-key
  "last written by this context" value and drop an echo that equals it.

### F9 — Name length rule ignores whitespace; the counter does not (Info, Verified)

- **Files:** [`/src/adapters/ui/validationAdapter.ts`](/src/adapters/ui/validationAdapter.ts)
  `cleanString` (line 35), `stringLength` (line 107);
  [`/src/adapters/ui/components/dialogs/forms/BookingTypeForm.vue`](/src/adapters/ui/components/dialogs/forms/BookingTypeForm.vue) line 87
- **Issue:** `cleanString` strips **all** whitespace, including inner spaces, before
  `stringLength` counts. The field's `:counter="32"` counts the raw text. So a name like
  `"Zinsen Tagesgeld Bank XY 2026 Q4 extra"` shows `38/32` in red, yet passes validation. In
  the other direction, `"A B"` counts as 2 characters.
- **Related:** `NAME_RULES` and `SYMBOL_RULES` (StockForm lines 32–46) are built once at setup
  with `t(...)`. A locale change while a dialog is open keeps the old-language messages.
  Cosmetic.

### F10 — Accounting year dropdown is unsorted; fees and taxes are always red (Info, Verified)

- **File:** [`/src/adapters/ui/components/dialogs/ShowAccounting.vue`](/src/adapters/ui/components/dialogs/ShowAccounting.vue) line 37, lines 147–158
- **Issue:**
  1. The year list is `Array.from(records.bookings.bookedYears)`, which follows Set
     insertion order, so it is effectively booking-list order, not sorted.
  2. The fees and taxes rows always get `sumClass: "color-red"`, while every other row
     colors by sign (`< 0`). A net tax refund, which is a positive sum, shows red.
- **Note:** Point 2 depends on the sign convention for `sumTaxes`/`sumFees`; check that
  before changing it.

### F11 — fnet drops non-EUR 52-week ranges (Info, Verified)

- **File:** [`/src/adapters/driven/fetch/providers/fnet.ts`](/src/adapters/driven/fetch/providers/fnet.ts) line 107
- **Issue:** `/[\d.]+,\d+(?=\s*EUR)/g` requires a trailing `EUR`, so a USD-quoted range
  yields `DEFAULT_VALUE` for min and max. This is documented in the comment at line 88, and
  listed here only for completeness next to F1 and F3.

---

## Checked and found correct

Areas I traced with specific failure hypotheses that did **not** hold:

- **FIFO lot logic:** `calculateInvestByStockId` (newest lots held) is consistent with
  `getRealizedWinLossByStockId`. `findOversoldSaleIds`'s 0.1-share tolerance is intentional
  (user decision).
- **Oversell guards:** present on save, delete, export and import.
- **Import pipeline:** validate → integrity → normalize → duplicates → oversold → confirm →
  rollback snapshot → atomic import → `records.init`. Rollback restores on failure.
  `existingCounts` in `useImportDialog` is only used as a boolean, so it is not a bug.
- **Export:** refuses when there are no accounts, when referential checks fail, or when
  stocks are oversold. It checks the size limit and verifies the round trip
  (`verifyExportIntegrity`).
- **Quote claims and freshness** (`runtime.claimStocks`, `isStockClaimCurrent`,
  `markStocksLoaded`, the never-reset generation counter) and the FX refresh ordering
  (pages cleared in the same tick as the divisor write).
- **`httpClient` retry and timeout handling, `httpCache` LRU eviction, `parseOnvistaDates`.**
- **StockForm:** the ISIN auto-fill is guarded against out-of-order responses by
  `isinUpdateSeq`. UpdateStock passes `previousIsin` correctly to
  `refreshQuoteIfIsinChanged`.
- **AccountForm:** IBAN is disabled on update and has no rules there, so the
  locked-account bug cannot recur. SWIFT uses `acceptUnchanged`. The duplicate IBAN check
  uses the cleaned, uppercased value.
- **UpdateBooking:** tax and fee pairs are split by sign correctly, and a `DATE.ISO`
  placeholder exDate becomes `""`.
- **TitleBar:** stale account switches are discarded by `accountUpdateSeq`. The failure path
  reverts to `lastConfirmedAccountId` and reloads its records. The connection probe has an
  abort controller and a sequence guard.
- **`useMenu`:** destructive actions confirm first. A "confirmation already open" error
  maps to cancel. `openLink` goes through `sanitizeExternalUrl` and opens with
  `noopener,noreferrer`.
- **`useHeaderBarActions`:** the update-quote controller aborts the previous run, and the
  `finally` block always balances begin/end of loading and download.
- **Single-tab guard and background:** survivor choice is consistent (lowest id) across
  `ensureSingleAppTab`, `closeDuplicateAppTab` and the toolbar click. Errors fail open, which
  is intentional.
- **`importExportAdapter`:** empty file, oversize file, invalid JSON and non-object JSON
  are all rejected before validation.
- **`validateISIN`:** the Luhn digit expansion and doubling direction are correct.
  **`sanitizeExternalUrl`:** allows only http(s) and rejects URLs with credentials.
- **CurrencyInput:** the blur emit is safe, because clicking OK blurs the field first and
  Enter does not submit.

## Coverage gaps

- Not read line by line: `database/migrator.ts`, `connectionManager.ts`, `healthChecker.ts`,
  `batchOperations.ts` past line 140, `bookingTypeRepository.ts`, `repositoryFactory.ts`,
  `wstreetIndexes.ts`, `wstreetMaterials.ts`, the plugins (`i18n`, `router`, `vuetify`,
  `themeSync`, `currencySync`), `OptionsIndex.vue` and its tabs, `InfoBar.vue`,
  `FooterBar.vue`, `HeaderBar.vue` template, `AlertOverlay.vue`, `alertAdapter.ts`,
  `faviconAdapter.ts`, `taskAdapter.ts`, `useExportDialog.ts`, `errorHandling.ts`.
  Earlier full-coverage rounds found these quiet, but their git mtimes were not checked this
  round.
- F2 and F8 depend on live markup and on cross-context event timing. Neither was
  reproduced.
