# Audit of `src/`, 2026-12-24, second round

Branch `dev-812`, commit `776d9a1`.

| Severity | Count | Fixed |
|----------|-------|-------|
| High     | 2     | 2     |
| Medium   | 1     | 1     |
| Low      | 0     | 0     |
| Question | 1     | 1     |

## Scope & method

- Focused round, read directly, without subagents. The whole tree was read earlier the same day (commit
  `ebd9c9a`), so this round took the three fixes made since then and every place that loads, discards or
  invalidates quotes: the runtime and portfolio stores, `companyQuoteLoader`, `useOnlineStockData`,
  `stockQuoteRefresh`, `useHeaderBarActions`, `AppIndex`, `CompanyContent`, `appAdapter`, the stock and
  booking usecases, `AddStock`, `FadeInStock` and the currency detection of the providers.
- The findings were reproduced with the real loader, stores and quote code; only the network was faked.
  For finding 1 that was done with a changed page size; the stock edits make the same call.
- Locale files: `lint:i18n` passes; `de` and `en` have the same keys (363 and 23) and placeholders.

## Findings

### 1. High: changing the page size or a stock while quotes load discards them for good

**File**: `src/adapters/ui/composables/useOnlineStockData.ts:240` and `:315`; triggered by
`src/adapters/ui/views/AppIndex.vue:69`, `src/app/usecases/stocks.ts:63`, `:95`, `:119`, `:154` and
`src/app/usecases/bookings.ts:204` (undo).

**Issue**: These places call `clearStocksPages()`, which also makes every load in flight drop its result.
Nothing starts a new load, except for the visible rows if they changed.

**Failure scenario**: Open the company view and change the items per page, or edit, add or delete a stock,
before the quotes have arrived. Reproduced: 8 stocks, page size 9 to 25: all 8 stay without a quote. 30
stocks, page size 10 to 15: 15 stay without one. They count as 0 in the depot total.

**Suggested fix**: In `loadOnlineData`, load again the stocks whose claim was cleared rather than taken over
by a newer load.

**Status**: fixed

### 2. High: a stock faded in on a page that is not shown gets no quote

**File**: `src/adapters/ui/components/dialogs/FadeInStock.vue:62`

**Issue**: Only a change of the visible rows loads quotes. `AddStock` therefore loads its new stock itself;
`FadeInStock` does not.

**Failure scenario**: A stock with holdings is faded out, which the form allows. Fade it in on the company
view, and let it land on page 2 while page 1 is shown. Reproduced in the loader: it stays at 0, so the
depot total is too low.

**Suggested fix**: Call `refreshStockQuote` after saving, as `AddStock` does.

**Status**: fixed

### 3. Medium: "Update quotes" skips stocks when the page size changes meanwhile

**File**: `src/adapters/ui/composables/useOnlineStockData.ts:427` (`refreshAllOnlineData`)

**Issue**: The number of pages is fixed at the start, but each page is cut with the current page size.

**Failure scenario**: 30 stocks, page size 10, changed to 5 during the update: reproduced, 15 stocks are not
updated and keep their old quotes, without a message.

**Suggested fix**: Fix the list of stocks at the start as well.

**Status**: fixed

## Question, decided

### Q1. A quote in CHF, GBP or another unrecognized currency is taken as EUR

**File**: `src/adapters/driven/fetch/providerUtils.ts:91` (`detectCurrency`), used by the ard, goyax and
wstreet providers.

`detectCurrency` knows EUR, USD, CAD, AUD, NZD, HKD and SGD. For anything else it reports "unknown", and the
providers then assume EUR, so a page showing "100,00 CHF" would count as 100 EUR. The rates for such
currencies could be loaded already. Whether these providers ever show such a price for a stock was not
checked on their live pages, so this is a suspicion, not a finding.

**Status**: decided and changed. CHF and GBP are recognized; without a rate the previous quote stays, with a
message. Other currencies, and British prices in pence (GBp, GBX), are still taken as EUR.

## Checked and confirmed correct

- The catch-up after an aborted page load (`511ccbc`): it ends, stops when the view is left, and is itself
  caught up when another page change aborts it.
- Symbols compared as stored (`9594c5d`), and the previous quote kept without a rate (`4f62cf6`).
- `refreshExchangeRates`: when a rate moves, the watcher in `CompanyContent` loads the quotes again.
- Changing the ISIN drops the old quote, and a late answer for the old ISIN is discarded.
- Import, account switch and adding bookings are not offered on the company view, and opening it loads
  what is missing.

## Coverage gaps / caveats

- Files unrelated to quotes were not read again.
- The e2e suite was not run, and nothing was tried in a real Firefox.
