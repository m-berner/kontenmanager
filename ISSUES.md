# src/ audit — 2026-12-19, round 3 (full tree, re-check of rounds 1–2)

## Scope & method
- All `.ts`/`.vue` files under `src/` (plus `style.css`, `vue-shims.d.ts`, entrypoint `.html`)
  read in full by 4 parallel read-only subagents: domain + app (48), adapters/driven +
  container/context (35), ui/components + views (47), ui/stores + composables + entrypoints +
  plugins + validationAdapter (41). The run was interrupted by a usage limit and resumed.
- Each slice also reviewed every commit since `9d57de6` in its area (rounds 1 and 2).
- Every finding below was re-checked by hand against current code.
- Locale files: `lint:i18n` passes (incl. the new dynamic-key check); de/en `gui.json` 327/327,
  `messages.json` 19/19 keys; 0 placeholder-token mismatches.

## Findings
No High or Medium findings this round.

### R3-1 — Low — the response body is read outside the timeout and the caller's abort
- **File:** `src/adapters/driven/fetch/httpClient.ts` (`fetchWithRetry`'s `finally`, then
  `response.text()` in `fetchWithCache` / `fetchTextWithCacheFollowRedirect`)
- **Issue:** the 30 s timer and the caller-abort listener are removed as soon as headers arrive;
  the body is read afterwards with neither.
- **Failure scenario:** a provider sends headers, then stalls the body → that request never
  settles, so the whole `Promise.all`/`allSettled` in `fetchMinRateMaxData` / `fetchDateData` /
  `fetchExchangesData` hangs, and CompanyContent's abort no longer reaches it. No bad data (the
  generation guard holds), but a hung load and a leaked request.
- **Suggested fix:** read the body inside `fetchWithRetry`'s try/finally.
- **Status:** fixed — body read inside `fetchWithRetry`'s protection via a shared `fetchAndRead`; 2 tests (fail without the fix)

### R3-2 — Low — a synchronous `transaction()` failure escapes as a raw DOMException
- **File:** `src/adapters/driven/database/transactionManager.ts:106`
- **Issue:** `getDatabase().transaction(...)` runs before the `try`, so `InvalidStateError`
  (connection force-closed, `onclose` not yet fired) or `NotFoundError` bypasses
  `wrapTransactionError` and reaches callers as a raw DOMException instead of an AppError.
- **Suggested fix:** wrap that call with `wrapTransactionError`.
- **Status:** fixed — `transaction()` call wrapped with `wrapTransactionError`; 1 test

### R3-3 — Low — the date sort key accepts non-ISO dates the rest of the app calls undated
- **File:** `src/domain/utils/utils.ts:383` (`isoSortKey` via `new Date(str)`)
- **Issue:** `"2024-6-1"`, `"2024/06/01"` sort at their real date in FIFO/invest/win-loss, but
  `isValidISODate`/`normalizeDate` treat them as undated (`""`).
- **Failure scenario:** legacy BUY 10 on `2024-01-10`, SELL 10 on `"2024-6-1"` → export (raw rows)
  sees no oversell and writes the backup; import (normalized rows, date `""` sorts oldest) sees
  the sale before the buy → refuses the app's own backup.
- **Suggested fix:** sort key from `utcDate` only when `isValidISODate`, else `-Infinity`.
- **Status:** fixed — `isoSortKey` uses `isValidISODate` + `utcDate`; 1 test

### R3-4 — Low — identical sticky "quotes failed" alerts pile up
- **Files:** `src/adapters/ui/stores/alerts.ts:134` (`showAlert`, no dedup);
  `composables/useOnlineStockData.ts` (`duration: null`)
- **Failure scenario:** one ISIN keeps failing → every page reload after the 1-minute freshness
  (paging, re-sort, FX watcher) queues another non-dismissing copy; the adapter's rate limit only
  blocks repeats within ~1.5 s, so N copies must be closed one by one.
- **Suggested fix:** `showAlert` skips an alert identical (type, title, message) to the current
  or a queued one.
- **Status:** fixed — only identical alerts that stay until closed are collapsed; auto-dismissing repeats still queue; 2 tests

### R3-5 — Low — opening a row menu highlights every entry in it
- **File:** `src/adapters/ui/components/DotMenu.vue:73`
- **Issue:** `:is-highlighted="highlightedItems.has(recordId)"` is the same for every item, so
  for ~3 s all entries (including Delete) render as active. It carries no information; the row's
  button color already shows the highlight.
- **Suggested fix:** drop the binding.
- **Status:** fixed — binding and prop removed by user decision; the row button's color still marks the row

### R3-6 — Low — dead CSS
- `src/adapters/ui/style.css:109` `.color-green` has no user (missed by `367d1ae`).
- **Status:** fixed

### R3-7 — Low — doc drift in `src/app/usecases/README.md`
- Quote-refresh tree (~730-735) still says dates are persisted via `stocks.save()` and marks the
  page loaded unconditionally (since `4c6d0ef`: `updateDates`, generation re-check).
- Booking trees §3.1–3.3 (~389-448): no oversell / blank-date / no-account guards, no
  `clearStocksPages`; §3.1 lists `resetTeleport()` (add deliberately doesn't); §3.3 names
  `deleteBookingUsecase` / `bookingRepository.remove` (really `removeBookingUsecase` /
  `repositories.bookings.delete`) and a confirmation step the e2e table says doesn't exist.
- **Status:** fixed (the "Confirms" step in §3.3 is correct — `useMenuAction` confirms; the e2e test name only means the test auto-confirms)

## Suspicions without a concrete failure scenario (not fixed)
- A fetched date > 0 always replaces the stored one, even a past fetched date over a future
  manual one; depends on finanzen.net row order (403'd).
- Quote currencies other than EUR/USD get divisor 1; no provider verified to return one.
- `useDialogGuards.validateForm` rethrowing outside the operation's try if Vuetify's `validate()`
  throws.
- `updateDates` re-runs `validateStock` on the stored row; an old row failing today's validation
  would never persist fetched dates (only logged).
- Imports wire `deps.clearStocksPages?.()` separately; redundant, not broken.
- Field errors stay visible after correction until the next OK (`validate-on="submit"`), UX.
- Post-AddStock refresh and `onCurrentItems` may fetch the same page twice; generation guard
  drops one write-back.
- An imported date-time `cMeetingDay` now renders blank instead of one day off (`cbc0796`).

## Checked and confirmed correct
- Round-2 fixes: `7ef76c2` (`fetchedOrKept`: no permanent block, UTC-consistent, invalid stored
  values guarded), `a3c017d` (all six busy overlays persistent; `withLoading`'s `finally` means
  a persistent overlay can't trap the user; DialogPort/AlertOverlay already persistent),
  `cbc0796`, `672d1bf`, `48fe32e`, `92bb9db` (comments match code), `8e96cb2`.
- Round-1 fixes re-verified: `668d81e`, `4c6d0ef`, `0ecc48b`, `f7081f3` (no provider can now
  emit a comma decimal), `64b8215`, `bc55c0f` (every `d()` is `"short"` on a `utcDate` value).
- IndexedDB lifecycle, batch atomicity, repositories' blank-identifier guards, httpCache TTLs,
  migrator gates, account/booking usecase rollbacks and guards, layer boundaries.

## Coverage gaps / caveats
- Static reading only; `test:e2e` not run.
- ~~`i18n-lint.mjs` checks a template-literal key exactly only if its `${expression}` is declared
  in `DYNAMIC_KEY_VALUES`, and can't see a key held in a plain variable.~~ Closed: the lint now
  resolves each `${expression}` with the TypeScript type checker (`scripts/i18n-key-sources.mjs`),
  expands union-typed key arguments, and checks every key-shaped string literal wherever it is
  stored. Remaining blind spot: an expression typed as a plain `string` is checked as a pattern
  only (with a notice), and a key assembled by concatenation is not seen.
