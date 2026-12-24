# Source audit 2026-12-24, fifth round (`d4796fe`)

## Scope & method

- The changes to `src/` since the fourth round (exchange rates, quote loading, info bar) and what they interact with:
  account switch, currency edit, provider change. Read directly, no subagents.
- An integration test over the real `appAdapter`, `externalDataLoader`, `companyQuoteLoader`, `useOnlineStockData` and
  stores, with `AppIndex`'s watchers rebuilt and only the network faked: 8,000 random sequences.
- Locale files: `lint:i18n`, key sets and placeholders of `de` and `en`.

## Findings

### M1 (Medium): commodity price converted with the previous currency's rate

- **File**: `src/adapters/driven/appAdapter.ts:580` (`refreshExchangeRates`)
- **Issue**: with the provider "none" the function returned before it reset the rates.
- **Failure scenario**: EUR account, gold loaded at 4,000 USD, rate 1.25. Set the provider to "none", then switch to a
  USD account: the info bar shows "$4,000.00 / $3,200.00".
- **Suggested fix**: reset the rates in that case too, and use the saved rate for the new currency if there is one.
- **Status**: fixed.

### L1 (Low): shown quotes not loaded after a provider change without exchange rates

- **File**: `src/adapters/ui/views/CompanyContent.vue:169`
- **Issue**: the open view reloads only when a rate changes. If the rates are missing before and after the provider
  change, none does.
- **Failure scenario**: provider "none", company view open, no exchange rate can be loaded. Choose wallstreet-online on
  the options page: all prices stay blank, those in the account's own currency too, until "update quotes".
- **Suggested fix**: reload on a provider change as well.
- **Status**: fixed.

## Checked and confirmed correct

- No sequence ended with a wrong stock price; a price without a rate was blank or in the right currency.
- Quotes never stay waiting for rates (`areRatesPending` always ends).
- An account switch cannot leave the holdings of other table pages without quotes: the account selection is disabled
  in the company view, and opening the view loads them.

## Coverage gaps / caveats

- `src/` outside these areas was read in the earlier rounds of the day and is unchanged.
- Quotes in pence or another unknown currency are still taken as EUR.
- The e2e suite was not run.
