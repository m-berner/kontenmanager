# ISSUES — bug scan of `src/`, 2026-12-21 (round 4)

## Scope & method

- **The question:** does `src/` contain bugs? Report only; nothing below is fixed yet.
- **Branch and commit:** `dev-810` at `2ffd4d1`. Read inline, with no subagents.
- **Focus:** the code that changed after the last audit round, read in full and diffed
  against the version before it:
  - `743fda1`, the new host-permission check: `browserAdapter.ts` (`missingHostPermissions`,
    `requestHostPermissions`), `composables/useHostPermissions.ts` and `views/AppIndex.vue`.
  - The round-3 refactors S1–S5, S7 and S8: `stores/settings.ts` (the `persistedRef` table),
    `driven/appAdapter.ts` (`fillInfoMap`, `noFetch`, removed `reset`),
    `ui/validationAdapter.ts` (the `fromDomain` fallback), `CreditDebitFieldset.vue`,
    `composables/useDialogGuards.ts`, `driven/taskAdapter.ts` and
    `composables/useAccountSwitch.ts`.
  - The round-2 fixes N1–N3: `writeBufferToFile` (it now waits for the download to finish),
    the per-host slot and timeout in `fetch/httpClient.ts`, and `useResetStorage.ts`, which
    keeps `sLastFxRates`.
  - The FX fallback chain (fx-rate.net, then the ECB, then the saved rate):
    `fetch/providers/ecb.ts` and `appAdapter.ts`, lines 380–582.
  - `usecases/backup/import.ts` and `backup/export.ts`, after the import integrity checks
    were removed.
  - The lot-matching and portfolio functions in `domain/logic.ts` (lines 30–500).
- **Not read in this round:** most of the other ~165 files. Earlier rounds read them, and
  they have not changed since.
- **Local gate:** `npm run check` passes: lint, i18n lint, `vue-tsc` and 1301/1301 unit tests.
  The e2e tests were not run.
- **Tags:**
  - **Verified:** confirmed by reading every writer and reader involved, or with grep.
  - **Reasoned:** follows from the code, but was not reproduced at runtime.

## Summary

| #  | Severity | Tag      | Area                                      | Finding                                                                          |
|----|----------|----------|-------------------------------------------|----------------------------------------------------------------------------------|
| R1 | Low      | Reasoned | `driven/appAdapter.ts`                    | The saved-rate FX fallback is not shown in the InfoBar; the ECB fallback is      |
| R2 | Info     | Verified | `views/AppIndex.vue`                      | The new host-permission banner sits under the other banner's comment             |
| R3 | Info     | Verified | `fetch/httpClient.ts`, `fetchAdapter.ts`  | `fetchWithRetry` has no caller, and it reads the body outside the timeout        |

No High or Medium finding.

**Status (2026-12-21): all three fixed**, one commit each, with `npm run check` green
(1301/1301 unit tests; e2e not run):

- **R1:** `82e175d`. The saved rate now goes through `applyBaseRates`, and a unit test checks
  `infoExchanges`.
- **R2:** `2a16023`. The comment was moved back to the degraded-fetch alert.
- **R3:** `8e4f3f5`. `fetchWithRetry` was deleted, and its tests now run the same core
  through `fetchTextNoCache`.

## Details

### R1 — the saved-rate fallback is not mirrored into `infoExchanges` (Low, Reasoned)

`applyBaseExchangeResult` (`src/adapters/driven/appAdapter.ts`) writes a fallback rate for a
failed base pair in one of two ways:

- **ECB rate, line 469:** written through `applyBaseRates`. This sets the divisor
  (`curUsd`/`curEur`) **and** copies a pair the user also selected for the InfoBar into
  `runtime.infoExchanges` (lines 492–501).
- **Saved rate, line 479:** written through `processExchangeBase` only. This sets the divisor,
  but not `infoExchanges`.

Both branches come from the same commit (`85e746d`), and nothing in the code explains why
they differ.

**Scenario:** the display currency is EUR, and the InfoBar shows the default pair `EURUSD`.
`EURUSD` is also the base pair, so the info fetch skips it, and its InfoBar value comes only
from the base-pair path. Suppose fx-rate.net fails at boot, and the ECB fails too (it is down,
or `www.ecb.europa.eu` is not granted, the case `743fda1` was written for). Then:

- Quotes are converted with the saved rate, and the degraded banner names it ("saved, as of
  …").
- The InfoBar shows no value for `EURUSD`, although a rate is being used for every conversion.
- `getStatus()` reports `fetch.exchanges` as false, since `infoExchanges` is empty. That is
  right, because `baseRatesOk` is false anyway.
- **Follow-on:** later, the user may change the InfoBar selection on the options page while
  fx-rate.net is reachable again. `fetchMissingMarketData` (`marketDataTopUp.ts`) sees
  `EURUSD` missing from `infoExchanges` and fetches the live rate into it, but it never
  touches the divisors. The InfoBar then shows the live rate, while every quote is still
  converted with the older saved rate.

With the ECB fallback, the InfoBar and the divisor always show the same rate, so the two
fallbacks behave differently.

**Suggested fix:** write the saved rates with `applyBaseRates(stores, saved.map(...))` as
well. Before changing it, decide whether the InfoBar should show a rate that may be up to
7 days old (`FX_LAST_GOOD_MAX_AGE_MS`). The banner already gives its source and date, so
showing it looks consistent.

### R2 — the host-permission banner sits under the wrong comment (Info, Verified)

In `src/adapters/ui/views/AppIndex.vue` (lines 353–391), `743fda1` inserted its comment and
the new `v-alert` between the **existing** comment and the alert that comment describes.
The template now reads:

1. the "Non-critical: the app works without market data … Closable" comment (line 354);
2. the new "Without a host permission …" comment (line 359);
3. the host-permission `v-alert`;
4. the degraded-fetch `v-alert` (line 384). Comment 1 was written for this alert, but it no
   longer sits next to it.

There is no runtime effect. Move comment 1 down to the degraded-fetch alert.

### R3 — `fetchWithRetry` is dead, and its body read has no protection (Info, Verified)

`fetchWithRetry` (`fetch/httpClient.ts:105`) is exported, re-exported from `fetchAdapter.ts`
(lines 68 and 74), and listed on the adapter object. Nothing in `src/` calls it; only its
tests do. All four live fetch paths use `fetchAndRead` with a `read` callback instead.

It is also the one path that does not get the protection `fetchAndRead`'s own doc comment
describes. Its `read` returns the `Response` unchanged, so:

- the host slot is released before the caller reads the body;
- the 30 s timeout and the caller-abort mirror are removed before the caller reads it.

A future caller that picks it from the adapter would bring back the "headers arrive, body
stalls, nothing can abort it" hang that `fetchAndRead` was written to fix.

**Suggested fix:** drop it from the adapter object and the re-export. It could also be
deleted together with its tests, the same treatment S2 gave `withRetry`.

## Checked and found correct

- **`useHostPermissions.grant()`:** `browser.permissions.request` is reached synchronously
  inside the click handler, with no earlier `await`. Firefox requires that.
  `[...origins]` turns the reactive array into a plain one. `missingHostPermissions` and
  `requestHostPermissions` both fail open, so a failing check cannot stop the app.
  `hostOfPattern` handles every pattern in `manifest.json`, including the one with a path
  (tagesschau).
- **S1 settings table:** the defaults are unchanged (`ACTIVE_ACCOUNT_ID` is still -1). Arrays
  are still cloned for each use, and `init` and the listener now cover the same 15 keys.
  `sLastFxRates` is deliberately not in the table: `appAdapter` owns it.
- **S4 `fillInfoMap`/`noFetch`:** these behave the same as the three functions they replace.
  The removed `reset()` and `records.clean`/`resetTeleport` members of `AppStores` had no
  other user.
- **S7/S8 `fromDomain` fallback:** IBAN, ISIN and SWIFT each fall back to their own
  `format` message (`msgArray[2]`). Each key exists in both locales.
- **S3 `CreditDebitFieldset`:** it uses the same `amountRules` cross-check as before, with
  the other side's value passed in.
- **S5:** `useAccountSwitch` never called the removed `setActiveAccountId`. Its rollback and
  echo bookkeeping are unchanged.
- **N1 `writeBufferToFile`:** every exit path calls `cleanup` exactly once, and the
  early-terminal map is checked after the id is known. A cancel from the downloads panel
  (`USER_CANCELED`) resolves `false`; any other interrupt throws.
- **N2 per-host slots:** a slot is released on every path, including a throw from `read`. An
  abort while waiting takes no slot, and a slot that is released passes straight to the next
  waiter.
- **N3 reset:** `getStorage([key])` is supported (`storageAdapter.ts:61`), and the FX rates
  are written back after `installStorageLocal`.
- **ECB provider:** pairs are derived as `perEur[to] / perEur[from]`, the same orientation as
  fx-rate.net's pairs. A currency the ECB does not publish is left out, not set to 1.
- **ECB and saved fallbacks together:** a mixed result (one pair from each) would mislabel
  the banner's source. It cannot happen: the ECB covers both base pairs of a currency, or
  neither.
- **Import:** the oversell refusal runs on the normalized data, before both confirmations
  and before the rollback snapshot. The active id is persisted only after `prepareRollback`.
- **`domain/logic.ts`:** `getRealizedWinLossByStockId`, `findOversoldSaleIds` and
  `calculateInvestByStockId` use the same trade order and the same 0.1-share tolerance.

## Coverage gaps

- Only the files listed under "Focus" were read in this round. The rest of the tree was last
  read in full on 2026-12-19/20.
- R1 was not reproduced in a browser.
- The host-permission prompt has no automated test of the user-gesture requirement. The unit
  tests mock `requestHostPermissions`, and the e2e harness does not stub `browser.permissions`.
