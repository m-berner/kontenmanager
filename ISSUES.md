# ISSUES — scoped audit 2026-12-19

## Scope & method

A scoped audit, read inline with no subagents and **report-only: nothing was fixed**. It
covers the `src/` code changed by the commits after round 6: `c7692c0`, `16e8e1b`, `4e34b16`,
`bb685f4`, `a454299` and `035da63`, which is 22 non-test files. For each file I read the diff,
the changed code and its direct callers:

- `adapters/driven/fetchAdapter.ts` (`parseOnvistaDates`, onvista branch of `fetchDateData`,
  header-based fnet table pick), `fetch/httpClient.ts` (`fetchTextNoCache`), `appAdapter.ts`
  (market-data default flip)
- `domain/constants/core.ts`, `cachePolicy.ts`, `domain/types/uiLayer/fetch.ts`
- `adapters/ui/stores/runtime.ts` (per-stock claims), `stores/settings.ts` (`datesService`)
- `adapters/ui/composables/useOnlineStockData.ts`, `companyQuoteLoader.ts`, `holdingSweep.ts`,
  `stockQuoteRefresh.ts`
- `views/CompanyContent.vue`, `views/OptionsIndex.vue`, `components/DatesServiceSelector.vue`,
  `dialogs/AddStock.vue`, `dialogs/UpdateStock.vue`

Locale checks: `npm run lint:i18n` passes. The de/en key sets are identical (gui 330,
messages 19), and every shared key has the same placeholder tokens in both languages.

## Findings

### L1 — Visible page without holdings gets no quotes on mount (Low, Reasoned)

- **File:** `src/adapters/ui/composables/companyQuoteLoader.ts:230` (first-emit skip), with
  `planHoldingSweep` called at `:181` and `src/adapters/ui/views/CompanyContent.vue:211`
- **Issue:** `onCurrentItems` skips the table's first emit because "the mount sweep already
  loads the initial view". But `planHoldingSweep` skips every page that has no stock at or
  above `PORTFOLIO.MINIMUM_THRESHOLD`. `runtime.stocksPage` outlives the view and nothing
  resets it except the clamp. So when the remembered page holds only watchlist stocks (zero
  holdings), neither path fetches it.
- **Failure scenario:** On account A the user is on page 2, which has only zero-holding
  stocks. They switch to account B, which also has a page 2 without holdings (page 1 holds
  the positions, because `portfolio.active` sorts by holding size). `records.init` re-seeds
  the quotes with 0. When CompanyContent remounts, the sweep loads page 1 only, the first
  emit is skipped, and page 2 shows 0 prices until the user changes page or uses "update
  quotes". An import followed by a return to the view triggers it the same way.
- **Note:** This was already the behavior before the refactor (the old `loadRequiredPages`
  had the same holdings filter). The test `"skips the first emit, which the mount sweep
  already covers"` encodes the false premise.
- **Suggested fix:** On the first emit, fetch the rendered ids that are not fresh
  (`!runtime.isStockFresh(id, ONLINE_RATES_MAX_AGE_MS)`). Alternatively, have the mount
  sweep always include the visible page.
- **Status:** fixed: the sweep records the ids it planned, and the first emit fetches the rendered rows it left out that are not fresh (`companyQuoteLoader.ts`); regression test in `companyQuoteLoader.test.ts`

### L2 — ISIN correction keeps the previous security's dates and date throttle (Low, Reasoned)

- **File:** `src/adapters/ui/components/dialogs/UpdateStock.vue:81` (form carries
  `cAskDates` through), `src/adapters/ui/composables/useOnlineStockData.ts:200`
- **Issue:** On an ISIN change, `stocks.update` drops the quote fields and
  `refreshQuoteIfIsinChanged` re-fetches the quote. `cMeetingDay`, `cQuarterDay` and
  `cAskDates`, however, are saved unchanged. `loadOnlineData` asks for dates only when a date
  is past **and** `cAskDates` is past, so the new security never gets dates while the old
  ones are still ahead.
- **Failure scenario:** A stock is added with a wrong ISIN (another company), and its dates
  are fetched: AGM 2027-05-05, `cAskDates` = today + 7. The user corrects the ISIN. The row
  keeps showing the wrong company's AGM and quarterly dates until 2027-05-05, unless the user
  edits the date fields by hand.
- **Suggested fix:** When the ISIN changes, reset `cMeetingDay`, `cQuarterDay` and
  `cAskDates` to `DATE.ISO`, in `updateStockUsecase` or `mapStockFormToDb`, the same way the
  store already drops the quote fields.
- **Status:** fixed in `updateStockUsecase` (`resetDatesOnIsinChange`): on an ISIN change `cAskDates` is reset, and each date is reset unless the user changed it in the same edit; `RecordsStocksPort.items` now exposes cISIN/cMeetingDay/cQuarterDay; 3 tests in `stocks.test.ts`

## Checked and confirmed correct

- **`runtime.claimStocks` / `clearStocksPages`:** the generation counter is session-monotonic
  and is not reset by `.clear()`, so the 2026-09-24 regression (counter restarting at 1)
  cannot recur. The map is bounded by the number of stocks.
- **`useOnlineStockData` per-stock ownership:** the failure alert lists only the stocks this
  call still owns. The write-back and `markStocksLoaded` re-check ownership after every
  await, and a fully superseded call returns silently.
- **onvista `{gm: 0, qf: 0}` (no upcoming events)** does not wipe a future stored date:
  `fetchedOrKept` keeps a stored date that is still ahead. A stock page it cannot parse
  returns `null`, which counts as a failed lookup (failure TTL) and never as "no dates".
- **onvista cache keys:** the success key `dates:<url>` and the failure key both contain
  the provider's URL, so switching the provider does not serve the other provider's cached
  result.
- **An event dated today counts as upcoming** (`>= todayUtc`). Once that day has passed it
  is re-asked only after the 7-day `cAskDates` throttle, as intended.
- **fnet header-based table pick:** a page without a "Schätzung" table counts as a failed
  lookup, not as empty dates.
- **Market-data default flip:** an unset or unknown value falls back to "wstreet", and an
  explicitly saved "fnet" is kept. `DATES_SERVICE` is synced and watched like its siblings.
- **Abort path:** `fetchMinRateMaxData` rethrows an `AbortError` when the caller's signal
  aborts. The loader swallows it, so a superseded sweep raises no "fetch failed" alert.
- **AddStock/UpdateStock:** their refresh helpers keep the begin/end download pairing and
  isolate a failed refresh from the save that was already committed.

## Coverage gaps / caveats

- This was a scoped pass. Files the listed commits did not touch were not re-read.
- L1 and L2 are traced by reading the code and are not reproduced at runtime.
- `parseOnvistaDates` was checked against its documented `__NEXT_DATA__` shape only, not
  against a live onvista page.
- The audit itself ran no tests. After the L1/L2 fixes `npm run check` passed (1118/1118 unit tests). `test:e2e` was not run.
