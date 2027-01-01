# Audit of `src/`, 2027-01-01 (thirteenth and fourteenth round), at cd66e4f

## Scope & method

- Thirteenth round: all of `src/`, read inline without subagents, partly with comments stripped.
- Fourteenth round, same day, no new program code: constant tables, validators, quote providers and
  HTTP client, `logic.ts`, form mapping and typed amounts, booking dialogs, usecases, quote loading,
  entrypoints, PIN and backup encryption. The country codes were compared with ISO 3166, the IBAN
  lengths with the SWIFT registry, and all 25 index and commodity pages were loaded live.
- Locale files, both rounds: `lint:i18n`, key parity and placeholder parity between `de` and `en`.

## Findings

### 1. Medium: stocks with an `AN` ISIN cannot be added

- **File:** `src/domain/constants/core.ts` (`VALID_COUNTRY_CODES`), used by `validateISIN` in
  `src/domain/validation/rules.ts`
- **Issue:** `AN` (Netherlands Antilles) is missing. The country was dissolved in 2010, but ISINs
  issued under it stay valid.
- **Failure scenario:** add SLB (Schlumberger) with its current ISIN `AN8068571086` → the form
  reports an invalid country and the stock cannot be saved.
- **Suggested fix:** add `AN` to the list.
- **Status:** fixed, with a test in `tests/unit/domain/validation/rules.test.ts`

### 2. Low: the info bar shows the S&P/TSX 60 as "S&P/TSX"

- **File:** `src/domain/constants/core.ts` (`SETTINGS.INDEXES`), page name in
  `src/adapters/driven/fetch/providers/wstreetIndexes.ts`
- **Issue:** the page loaded is that of the S&P/TSX 60. Without the number, the name means the
  Composite, whose level is many times higher.
- **Failure scenario:** select "S&P/TSX" → the info bar shows 2,114 points, which looks like a wrong
  level of the Composite.
- **Suggested fix:** name the index "S&P/TSX 60".
- **Status:** fixed, with a test in
  `tests/unit/adapters/driven/fetch/providers/wstreetIndexes.test.ts`

### 3. Info: comments said aluminum and lead have no USD price

- **File:** `wstreetMaterials.ts`, `fetchAdapter.ts`
- **Issue:** both pages are quoted in USD now. The check itself is right and stays.
- **Status:** comments corrected

## Open question

- Crypto ISINs (`XF000BTC0017`, `XTV15WLZJMF0`, both with a valid check digit) are refused as an
  invalid country. Nothing in the app says that it covers crypto, so this was left alone.

## Checked and confirmed correct

- `AppIndex.start()` calls `settings.load()` outside its `try`: `load()` handles its own errors.
- Undo after an account switch or an import: restores check the active account, an import
  dismisses a pending undo.
- Quote loads discarded by `clearStocksPages`: `loadOnlineData` requests them again.
- Enter in an amount field: `BaseDialogForm` leaves the field first, so the typed amount is saved.
- All 15 index and 10 commodity pages answer, carry a value, and all commodities are in USD.

## Coverage gaps / caveats

- e2e tests were not run. Real Firefox was not tried, and no live stock quote page in this round.
- Not read again in the fourteenth round: database adapter, most stores, options page, import and
  export dialogs, plugins.
- Type-only files (`src/domain/types/**`) were covered by the type checker, not read.
- Suspicion only, not fixed: `detectCurrency` would read dollar symbols it does not list, such as
  `NT$` or `MX$`, as USD. No provider page showing one is known.
