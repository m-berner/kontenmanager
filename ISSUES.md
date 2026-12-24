# Audit of `src/`, 2026-12-24

Branch `dev-812`, commit `ebd9c9a`, manifest version 2026.812, database schema 31.

| Severity | Count | Fixed |
|----------|-------|-------|
| High     | 1     | 1     |
| Medium   | 0     | 0     |
| Low      | 1     | 1     |
| Question | 1     | 1     |

## Scope & method

- Read directly, without subagents: `src/domain`, `src/app/usecases`, `src/adapters/driven` and
  `src/adapters/ui` (stores, composables, components, dialogs, views, entrypoints, plugins), plus the
  two container files.
- Both findings and the question were reproduced with a temporary Vitest file, since removed. It ran
  the real loader, stores and rules; only the network was faked.
- Locale files: `npm run lint:i18n` passes. `de` and `en` have the same keys (`gui.json` 362,
  `messages.json` 23) and the same placeholders.
- Gate on the unchanged tree: `lint`, `lint:i18n`, `test:typescript` and `test:unit` (134 files, 1,555
  tests) all pass. No existing test covers the findings.

## Findings

### 1. High: paging quickly while quotes load leaves holdings without a quote, and the depot total too low

**File**: `src/adapters/ui/composables/companyQuoteLoader.ts:123` (`refreshVisible`), `:213`
(`onCurrentItems`) and `:238` (`onDivisorsChanged`); the write-back guard is in
`src/adapters/ui/composables/useOnlineStockData.ts:175` and `:304`.

**Issue**: Opening the company view starts a sweep that loads every page with holdings. A page change
or sort starts a second load for the visible rows, which claims those stocks, so the sweep drops its
own result for them. The next page change aborts that second load. Now neither load writes the
quotes, and nothing starts a new sweep.

**Failure scenario**: The depot has holdings on three pages. Open the company view and click to page 2
and then page 3 before the quotes have arrived. Reproduced with one stock per page, every quote 150:

| Clicks during the sweep | Quotes for pages 1, 2, 3 |
|-------------------------|--------------------------|
| none                    | 150, 150, 150            |
| page 2                  | 150, 150, 150            |
| page 2, then page 3     | 150, **0**, 150          |

`isDownloading` is false again at the end, so the title bar shows its depot total, with the holdings of
page 2 counted as 0 and no message. It stays that way until page 2 is shown again, the quotes are
updated, or the view is reopened.

The same gap exists after a change of the exchange rates (from reading, not reproduced): if a page
change aborts the visible refresh, `onDivisorsChanged` skips its sweep. Its comment says the newer
fetch's own trigger handles the rest, but `onCurrentItems` never sweeps. The other holding pages then
keep quotes converted with the old rates.

**Suggested fix**: In `onCurrentItems`, run `sweepHoldingPages()` after a visible refresh that was not
superseded, as `onDivisorsChanged` already does. Fresh stocks are skipped, so the usual case costs no
extra requests. A sweep still in flight must not be restarted needlessly: a new sweep aborts the old
one, so wait for the running one first. Add the table above as a regression test with the real
`useOnlineStockData`, because the existing loader tests fake the loads and cannot see lost claims.

**Status**: fixed, but not with a full sweep: that would re-fetch every holding on each page change once
the quotes are older than a minute. The loader instead remembers which stocks an aborted load left
behind and loads only those; a sweep due after a rate change now follows the newer load.

### 2. Low: the duplicate check for stock symbols ignores spaces inside the symbol

**File**: `src/adapters/ui/validationAdapter.ts:161` (`symbolRules`); compare
`src/domain/validation/duplicates.ts:74` and `src/domain/mapping/formMapper.ts:48`.

**Issue**: The rule removes all spaces from the typed symbol before comparing. The stored symbol is
only trimmed and uppercased, so it keeps inner spaces, and so does the unique index `stocks_uk4`.

**Failure scenario** (both directions reproduced at the rule):

- `BRK B` is stored and `BRK B` is typed for a second stock: the form reports no duplicate. By the
  index definition, the save then fails with a general database error instead of a message on the field.
- `BRKB` is stored and `BRK B` is typed: the form refuses it as a duplicate, although the database
  would accept it.

`acceptUnchanged` (`validationAdapter.ts:349`) has the same mismatch: changing a stored `BRK B` to
`BRKB` counts as unchanged and skips the rules.

**Suggested fix**: Compare what gets stored: trim and uppercase, but keep inner spaces. Alternatively,
remove inner spaces when saving too; existing records would then need a look.

**Status**: fixed. The rule and `acceptUnchanged` now compare the symbol as it is stored.

## Question, decided

### Q1. Quotes in other currencies are shown unconverted when their exchange rate cannot be loaded

**File**: `src/adapters/ui/composables/useOnlineStockData.ts:103` and `:321`.

If the rate for a quote in CAD, AUD, NZD, HKD or SGD fails, the price is used as it is. Reproduced: a
quote of 150 HKD in a EUR account, without a rate, becomes 150 EUR. That is also what the depot total
adds up. Only the debug log mentions it.

The comment at line 100 describes this fallback as intended, so it is not counted as a bug. But the
figure is wrong and the user is not told. Options: keep it, show a message naming the companies, or
leave the previous quote in place.

**Status**: decided and changed. The previous quote stays, and a message names the companies. On the
first load there is no previous quote, so such a holding counts as 0 in the depot total until the rate
can be loaded. If the account's currency was changed just before, the previous quote is still in the old
currency until then.

## Checked and confirmed correct

- **Database**: event order in the connection manager, abort and quota handling in the transaction
  manager, the batch builder working on a snapshot.
- **Import and export**: rollback and restoring the active account, the export self-check, the oversell
  check, export download states. Import has no integrity check on purpose.
- **Accounts and undo**: the race guard on account switch, deleting and restoring an account, undo
  being dismissed by an import.
- **Settings**: recognizing the app's own storage writes.
- **Exchange rates**: the fallback order for USD and EUR (ECB, then the saved rate). "Update quotes"
  does not reload the rates, by design.
- **Quotes**: a failed quote counts as loaded until its 60 seconds are over; dates are reset when the
  ISIN changes.
- **Figures**: FIFO gains and losses, accounting totals, currency parsing in both languages. The
  0.1-share threshold is intended.
- **Views**: booking filter and search, the single-tab guard, table page sizes never being "all".

## Coverage gaps / caveats

- The files were read with comments removed. The comments were read for the code behind the findings,
  not everywhere.
- `src/domain/types` was skipped because it holds only types. The error table in
  `src/domain/errors.ts` and the end of `translationKeys.ts` were read only in part.
- The e2e suite was not run. Finding 1 was not tried in a real Firefox.
- The quote providers' live pages were not checked, so a changed page layout would not have shown up.
