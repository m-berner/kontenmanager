# Audit of 2026-12-27, second round

## Scope & method

Read directly, in full, what the first round of the day had left out: the database adapter and
repositories, the fetch layer and all quote providers, the app, browser, alert, storage and favicon
adapters, entrypoints, plugins, the remaining stores, composables, views, dialogs and small
components. Locale files: `lint:i18n`, de/en key parity (364 + 23 keys) and placeholders, all clean.

## Findings

### F1 (Medium) USD and EUR rates stay as old as the app tab

- **File:** `src/adapters/ui/composables/useHeaderBarActions.ts` (`updateQuote`), `appAdapter.ts`
- **Issue:** `runtime.curUsd`/`curEur` are written only by the first load and after a change of
  currency or provider. "Update quotes" clears the HTTP cache and loads new prices, but converts them
  with the rate from the start. Other currencies (`fetchOtherDivisors`) do get a current rate.
- **Failure scenario:** EUR account, USD stock, tab open since Monday (1 EUR = 1.10 USD). On Friday
  (1.13) "Update quotes" shows 113 USD as 102.73 EUR instead of 100.00 EUR; the depot total is off
  by the same 2.7 %, and nothing says so.
- **Suggested fix:** refresh the two rates with the quotes, without resetting them first.
- **Status:** fixed (`appAdapter.updateExchangeRates`)

### F2 (Medium) No market data after leaving "Deactivated"

- **File:** `src/adapters/ui/views/AppIndex.vue` (watcher on `settings.service`)
- **Issue:** the first load fetches nothing while the provider is "none". The watcher then refreshes
  only the two base rates, not the indexes, materials and other pairs.
- **Failure scenario:** start with "Deactivated", choose a provider: the info bar stays empty and the
  "market data unavailable" banner stays up until the app is reloaded.
- **Suggested fix:** also fetch the selected values that are missing.
- **Status:** fixed

### F3 (Low) "Deactivated" still fetches market data

- **File:** `src/adapters/ui/composables/marketDataTopUp.ts`
- **Issue:** the only loader without the check for "none".
- **Failure scenario:** provider "Deactivated", select an index on the options page: the app tab
  sends requests although fetching is switched off.
- **Suggested fix:** return early for "none".
- **Status:** fixed

### F4 (Low) A late company lookup overwrites the stock form

- **File:** `src/adapters/ui/components/dialogs/forms/StockForm.vue` (`onUpdateIsin`)
- **Issue:** the answer is dropped only if the ISIN field was edited again.
- **Failure scenario:** type the ISIN, then name and symbol while the lookup is slow. The answer
  replaces both, a failure empties both. After saving, it fills the emptied form with the previous
  company; after closing the dialog, a failure still raises an alert.
- **Suggested fix:** drop the answer if the ISIN differs or the dialog is closed; leave a field alone
  that changed meanwhile.
- **Status:** fixed

### F5 (Low) No company lookup for an ISIN pasted with spaces

- **File:** same function
- **Issue:** the length is checked before the spaces are removed. Validation and saving ignore them.
- **Failure scenario:** paste `US0378331005 `: accepted as valid, but name and symbol stay empty.
- **Suggested fix:** remove the spaces first.
- **Status:** fixed

### F6 (Low) Ctrl+click on a header link mixes two views

- **File:** `src/adapters/ui/views/HeaderBar.vue`, `useHeaderBarActions.ts`
- **Issue:** the links also call `setCurrentView`, although the router does so after each navigation.
  With Ctrl, Shift or Meta the router does not navigate in this tab.
- **Failure scenario:** Ctrl+click "Companies" on the home view: the bookings stay, but the header now
  offers "Add stock" and "Update quotes" instead of the booking actions.
- **Suggested fix:** leave the view to the router.
- **Status:** fixed

## Checked and confirmed correct

- Quick account switches, also with a failing one between them: the sequence check and
  `lastConfirmedAccountId` keep account and records together.
- `reloadCleared` cannot loop: it runs only for claims that a clear removed.
- An ISIN edited while its quote loads: the edit clears the claim, the old quote is discarded.
- `refreshStockQuote` for a stock on another page is fetched by id, not by position.
- Import rollback restores all accounts, but loads only the active one into the stores.

## Coverage gaps / caveats

- `npm run test:e2e` was not run. Provider parsing was read, not tried against the live sites.
- The code read in full in the first round was not read again.
