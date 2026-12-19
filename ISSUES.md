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
- **File:** `src/adapters/ui/views/CompanyContent.vue` — at audit time one
  `startOnlineLoad` controller was shared by `onBeforeMount`'s sweep,
  `onCurrentItems` and the `[curUsd, curEur]` watcher
- **Issue:** all three share one `AbortController`; any later
  `update:current-items` emit aborts the whole mount sweep (the AbortError is
  swallowed) and only the rows now on screen are fetched again.
- **Failure scenario:** holdings on pages 1–4; open /company and click page 2
  (or sort) before the sweep finishes: pages 3–4 never get quotes, and the
  depot chip silently sums only pages 1–2 until each page is visited.
- **Suggested fix:** give the mount sweep its own controller, so visible-row
  fetches only cancel each other; abort both on unmount.
- **Status:** fixed (`e7a6ccd`) — the sweep now has its own `sweepController`
  (`CompanyContent.vue:58`, `sweepHoldingPages` at `:203`), aborted on unmount.

### M2 — Medium: the mount sweep starts at the remembered page, skipping earlier holding pages
- **File:** `src/adapters/ui/views/CompanyContent.vue` — at audit time
  `onBeforeMount` called `loadRequiredPages(runtime.stocksPage, signal)`
- **Issue:** `runtime.stocksPage` outlives the view; after `records.init`
  (account switch, import, reset) every stock's `mValue` is 0 again, but the
  sweep only covers pages `stocksPage..n`.
- **Failure scenario:** on /company go to page 2, go Home, switch account
  (≥ 2 pages), return: page 1 — the largest holdings, `portfolio.active` sorts
  by holding size — is never quoted; the depot chip shows only the smaller
  positions.
- **Suggested fix:** sweep from page 1, skipping pages that are still fresh
  (`loadOnlineData` itself never skips a fresh page).
- **Status:** fixed (`4c09034`) — `sweepHoldingPages` calls
  `loadRequiredPages(1, signal)` (`CompanyContent.vue:210`).

### M3 — Medium: editing a stock's ISIN keeps the old security's quote
- **File:** `src/adapters/ui/stores/stocks.ts:111` (`update` re-attaches
  `mValue`/`mMin`/`mMax`), `src/adapters/ui/components/dialogs/UpdateStock.vue:119`
- **Issue:** the row id is unchanged, so `onCurrentItems` does not refetch, and
  `clearStocksPages()` doesn't repaint rows already on screen.
- **Failure scenario:** correct a mistyped ISIN via Update stock: the row keeps
  the previous security's price/range; win/loss and the depot chip are
  computed from it until the user pages or re-sorts.
- **Suggested fix:** drop the quote fields in `stocks.update` when `cISIN`
  changed, and refresh that one stock after the save, as `AddStock` does.
- **Status:** fixed (`927c5ab`) — `stocks.update` drops `mValue`/`mMin`/`mMax`
  on an ISIN change; UpdateStock re-fetches that one stock after the save.

### L1 — Low: a failed FX refresh's second page-cache clear discards the watcher's re-fetch
- **File:** `src/adapters/driven/appAdapter.ts` (`refreshExchangeRates`; first
  clear at `:577`, post-fetch clear now at `:603`)
- **Issue:** round 5's M1 fix clears the page cache after applying the result
  unconditionally. If the rate fetch fails, the divisors stay at the reset
  value 1, so the clear wipes the generation of the fetch the
  `[curUsd, curEur]` watcher started after the reset, and nothing re-fires.
- **Failure scenario:** on /company, change the quote provider (or switch
  accounts) while fx-rate.net fails: the visible rows keep the old
  provider's quotes with the old divisor (or stay blank) until paged. The
  degraded banner does show.
- **Suggested fix:** clear after applying only when a divisor actually changed.
- **Status:** fixed (`c4e72f2`) — the post-fetch clear runs only when
  `curUsd`/`curEur` changed.

### L2 — Low: enabling "depot" on an account can create a same-named second booking type
- **File:** `src/app/usecases/accounts.ts:70` (`createDefaultBookingTypes`)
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
- **Status:** fixed (`1810816`)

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

## Follow-up: the "Unconfirmed" list, investigated item by item

Every lead from this round's and round 5's "Unconfirmed" lists was traced to
either a concrete failure (fixed below) or a reason it cannot occur.

### Fixed

- **F1 — Medium: a quote-provider or FX change on /company left the other
  holding pages' quotes stale.** `CompanyContent.vue`'s `[curUsd, curEur]`
  watcher re-fetched only the visible rows; other pages kept no quote (after
  provider "none" → a real one) or quotes converted with the old divisors, and
  the depot chip summed them. The watcher now also runs the holding-page sweep
  (extracted as `sweepHoldingPages`) after the visible refresh.
- **F2 — Low: `detectNumberFormat` read a lone comma with 4+ fraction digits as
  English grouping** (`"1,3105"` → 13105, `"0,12345"` → 12345). English grouping
  has exactly 3 digits after a comma, so a lone comma is now always a German
  decimal. Tradegate already hit this in production (worked around by pinning
  `"de"`), and a test in `providerUtils.test.ts` asserted the wrong reading.
- **F3 — Low: import refused colliding identifiers only after the wipe was
  confirmed.** New `findDuplicateIdentifiers` (domain) runs on the normalized
  backup before any confirmation: an IBAN on two accounts, or an ISIN/symbol
  twice in one account, including pairs that collide only after the import
  strips spaces/uppercases. They used to pass every check and fail later with
  an opaque ConstraintError (rolled back, but after the user agreed to
  destroy their data).
- **F4 — Low: `checkDuplicateBookingTypeRoles` keyed on the raw
  `cAccountNumberID`**, so `"1"` and `1` counted as two accounts, while the import
  coerces both to account 1 (two Buy types → the second's bookings ignored).
  Now Number-coerced.
- **F5 — Low: a canceled "Save as" dialog was reported as an export error.**
  Firefox rejects `downloads.download()` with "Download canceled by the user"
  (Mozilla's saveAs test pins the text); `writeBufferToFile` now resolves
  `false` for it and the export usecase returns `cancelled: true`.
- **F6 — Low: `transactionManager.waitForCompletion` lost the failing request's
  error.** `tx.error` is still null while a request error bubbles; the
  rejection now takes the error event's target's `error`.
- **F7 — Low: non-numeric legacy (pre-30) tax/fee Credit/Debit fields skipped
  the import's numeric check** and were coerced to 0; the ten legacy names are
  now checked like the current fields.
- **F8 — Low (dead code / comment):** removed the undefined `menu-item` class
  from `MenuItem.vue`; corrected `AddStock.vue`'s comment on `res.page` (the
  viewed page, not the landing page; the stock is fetched by id).

### Confirmed not reachable / not a bug

- `updateBookingTypeUsecase` role change buy/sell/dividend → other: the role
  is copied from the loaded record (`dialogs/forms/BookingTypeForm.vue:48`); no UI edits it.
- `settings.applyStorageChange` echo: echoes arrive in write order, so the last
  one always carries the final value; losing a value needs two more user
  actions inside the few-ms echo window.
- Dialog titles / ShowAccounting labels not following a locale switch: the
  locale is set once at startup from the browser UI language (`i18n.ts:160`);
  nothing switches it at runtime.
- goyax `extractLastNumber` taking a trailing date: the live page (checked
  2026-12-19, SAP) matches only tier 2, whose "1 Jahr" cells are plain prices
  ("219,55" / "127,52").
- migrator `backfillBookingTypeRoles` collision with an explicit role: needs a
  pre-v28 DB with explicit `cRole` values, which no pre-v28 build could write.
- Legacy role guess by cID 1/2/3: left alone per the standing decision not to
  re-touch import role invariants.

### Second pass on the remaining three (2026-12-19)

The live sites were checked with browser-like request headers: fx-rate.net
then answers 200 (it only refuses a bare request); finanzen.net still answers
Akamai's 403, so its markup was read from Wayback Machine snapshots
(`/termine/sap` 2023-05 … 2026-05, `/indizes/` 2024-08 … 2026-12).

- **fx-rate.net `data-rate` — not a bug, removed.** The page has exactly one
  `[data-rate]` element (`div.display_area.parameters`, the requested pair),
  and its value is plain digits with a decimal point, no grouping, even for
  large rates (USD→IDR `18425.9`, USD→VND `26045.058392`). The regex takes
  the whole number.
- **fnet `"(e)"` date suffix — not a bug, removed.** The markup is literally
  `28.01.2027<span …>(e)*</span>` (2024/2025: `"21.10.2024 (e)*"`), so the
  string (not regex) `replaceAll("(e)*", "")` plus `trim()` leaves a
  10-character date.
- **fnet index title containment — not a bug, removed.** On the last full
  `/indizes/` snapshot (2026-07-19), every configured label has an exact
  case-folded title match (`"Euro Stoxx 50"` ↔ `EURO STOXX 50`), so the
  containment fallback never runs; the value is the link's first `<span>`
  (`24.830,98` → 24830.98 with the pinned `de` locale). The snapshots without
  `.index-world-map` have no `<title>`: bot-challenge pages, not a redesign.
- **New, found while checking the "(e)" lead — F9, Medium (latent):
  `fetchDateData` read the PAST dates table.** It took `tables[1]`, which was
  the upcoming table only while a news-teaser `.table` came first (snapshots
  2024-08, 2025-08). Since the 2026 layout (snapshot 2026-05) has just
  upcoming + past, `tables[1]` is "Tatsächliches EPS", so every stock got its
  last, already-held AGM and quarterly report as its "next" dates, which then
  re-qualify for a re-fetch every 7 days and get the same past dates again.
  Latent only because finanzen.net currently 403s the extension. **Fixed:**
  the table is now chosen by its header ("Schätzung EPS"); a page without it
  is a failed lookup (stored dates kept, backoff armed). Tests use both real
  layouts; the 2026-layout ones fail on the old code.
- **Sort vs. page-number keying — CONFIRMED and fixed (F10, Medium).**
  The mount sweep fetches *positional* pages (default order); the visible
  refresh in `onCurrentItems` fetches the *sorted* rows on screen under the
  same page number. Both share `stocksPageGeneration` and the freshness marker,
  keyed by page number only:
  1. Sort during the initial sweep: `refreshOnlineData(p, sortedIds)` bumps
     page p's generation, so the sweep's in-flight fetch for positional page p
     is discarded (`useOnlineStockData.ts:204`). Rows that the sort moved off
     page p keep no quote; nothing re-sweeps; the depot chip omits them until
     each is visited.
  2. FX/provider change while sorted: the divisor watcher's visible refresh
     marks page p fresh (`:342`), then `sweepHoldingPages` skips positional
     page p as fresh (`CompanyContent.vue:183`), so its off-screen rows keep
     quotes converted with the old divisors, and the depot chip sums them.
  **Fixed:** claims and freshness are tracked per stock id instead of per
  page number (`runtime.claimStocks`/`isStockClaimCurrent`,
  `markStocksLoaded`/`isStockFresh`; `clearStocksPages()` keeps its name and
  clears both). A newer call now supersedes an older one only for the stocks
  both cover, and the sweep re-fetches exactly the stale stocks of each
  positional page. The regression test (overlapping sweep and sorted refresh)
  fails on the old code with the sweep-only stock left at 0.

## Coverage gaps / caveats

- Unit gate green after the follow-up: `npm run check` 1066/1066
  (`test:typescript`, `lint`, `lint:i18n` included).
- Regression tests: L1 (confirmed to fail without the fix), M3, L2, F2–F7.
- No unit test for the `CompanyContent.vue` changes (M1, M2, F1, F10's
  per-stock sweep filter) or M3's
  `UpdateStock.vue` post-save refresh — no component test exists for either
  to extend.
- `test:e2e` not run this round (standing preference during audits), although
  M1–M3, F1 and F10 touch the /company flow.
- F9's test fixtures now carry a "Schätzung EPS" header row; the
  position-based tests relied on a dummy first `.table`.
- Round-6 commits (`e7a6ccd`..`329db05`) are on `dev-808`, not yet pushed.
