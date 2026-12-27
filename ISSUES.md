# Audit of `src/`, third round of 2026-12-27

## Scope & method

Read directly, no subagents: the source changes of both earlier rounds of the day, form mapping, amount parsing, form rules,
validators, duplicate checks and the exchange-rate path. A temporary probe ran 197 random mixes of "Update quotes", paging
and currency switches with the real stores, loaders and app adapter against a fake provider. Locale files: i18n lint, key
parity and placeholders.

## Findings

### F1 (Medium): "Update quotes" without a rate in use skips the ECB fallback and names a rate that is not used

- **File:** `src/adapters/driven/appAdapter.ts`, `updateExchangeRates`
- **Issue:** a failed fetch assumes that a rate is in use. If the start found none, the ECB is not asked, and the warning
  gives the date of a saved rate even if it is too old to be used.
- **Failure scenario:** the app starts offline, the saved EUR/USD rate is 10 days old, so there is no rate. Back online,
  fx-rate.net fails but the ECB answers. "Update quotes" leaves USD stocks at their old price, and the warning says
  conversions use the rate from 10 days ago.
- **Suggested fix:** without a rate in use, take the same fallbacks as at the start (ECB, then a recent saved rate).
- **Status:** fixed, with regression tests in `appAdapter.test.ts`

## Checked and confirmed correct

- Random probe: no price was converted with an outdated rate, and none was lost.
- `isDuplicateAccountIban` does not ignore case, but its caller passes the IBAN without spaces and in uppercase, as stored.
- Share count: a comma or empty text in the number field is rejected, not misread.

## Coverage gaps / caveats

- The rest of `src/` was read in the two earlier rounds of the day and not again.
- E2e not run. Rate and quote sites not tried live.
