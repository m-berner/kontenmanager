# Source audit 2026-12-24, fourth round (`296b9d4`)

## Scope & method

- `src/` is unchanged since `2507a95`, so this round tested what the earlier rounds of the day left open instead of
  rereading the same files. No subagents.
- Provider parsers: run on the pages the live run of 2026-12-24 saved, and compared with the text of those pages.
- Quote loading: 6,000 random sequences that begin while the exchange rates are still loading. The rates arrive at a
  random moment, or not at all.
- Read: the exchange-rate part of `appAdapter.ts`, `companyQuoteLoader.ts`, `useOnlineStockData.ts`.
- Locale files: `lint:i18n`, key sets and placeholders of `de` and `en`.

## Findings

No confirmed bugs.

## Question

### Q1: without any USD/EUR rate, a quote counts unconverted

- **File**: `src/adapters/ui/composables/useOnlineStockData.ts:322` (reads the divisor),
  `src/adapters/driven/appAdapter.ts:429` (resets it to 1); lines as of `296b9d4`
- **Issue**: documented behavior (`src/README.md`, "`1` shows the quote unconverted"), but it differs from the rule for
  all other currencies since `4f62cf6`: there the previous prices stay and a message names the companies.
- **Scenario**: EUR account, a stock quoted at 150 USD. fx-rate.net and the ECB both fail, and no saved rate is at most
  7 days old. The stock shows 150 EUR instead of about 140 EUR, and the depot total uses it. The banner only says that
  rates "may be missing or outdated".
- **Suggested fix**: treat a missing USD/EUR rate like any other missing rate.
- **Status**: fixed. A missing rate is now 0 instead of 1; each quote load asks for it once more, and without it the
  previous price stays and the message names the company. Quotes also wait while new rates load after a currency
  change, and changing the active account's currency drops the prices loaded in the old one.

## Checked and confirmed correct

- SAP price from goyax, wallstreet-online, tagesschau and Tradegate; 52-week low and high from the first three;
  DAX, gold, EUR/USD (fx-rate.net and ECB), and the onvista dates (general meeting 2027-05-05, next report 2027-01-28).
- Tradegate's price (189.95) is the middle of bid and ask, not "Last" (189.70).
- Random sequences during startup: every holding ends up with the right quote, 0 failures.
- `parseCurrency` misreads `de-AT` formatting, but the app only ever passes `de-DE` or `en-US`.

## Coverage gaps / caveats

- Only one stock (SAP, quoted in EUR) was checked on the real pages: no USD, pence or CHF page.
- Quotes in pence or another unknown currency are still taken as EUR.
- Without any USD rate, the InfoBar still shows a commodity's dollar figure unconverted as the second amount.
- The e2e suite was not run.
