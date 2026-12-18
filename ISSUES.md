# src/ audit — 2026-12-18, round 2 (full tree, re-check of round 1)

## Scope & method
- All `.ts`/`.vue` files under `src/` (plus `style.css`, `vue-shims.d.ts`, entrypoint `.html`)
  read in full by 4 parallel read-only subagents: domain + app (48), adapters/driven +
  container/context (35), ui/components + views (47), ui/stores + composables + entrypoints +
  plugins + validationAdapter (41).
- Each slice was also told to re-check the round-1 fix commits in its area
  (`668d81e`..`367d1ae`) for incompleteness or new asymmetries.
- Every finding below was re-checked by hand against current code (R2-2 against
  `node_modules/vuetify/lib/composables/proxiedModel.js`).
- Locale files: `lint:i18n` passes; de/en `gui.json` 326/326, `messages.json` 19/19 keys;
  0 placeholder-token mismatches.

## Findings

### R2-1 — Medium — a partial date answer overwrites a valid future date with 1970-01-01
- **File:** `src/adapters/ui/composables/useOnlineStockData.ts:284-287`
- **Issue:** dates are re-fetched when *either* date is in the past, and each field is then
  replaced independently: a `0` for one of them (row not found) writes `DATE.ISO`.
  `fetchDateData` (`fetchAdapter.ts:254-336`) also returns `{gm: 0, qf: 0}` as a success when the
  page has its 2 tables but no recognized row (a deliberate, tested "no dates" answer — but it is
  also what a renamed row label produces).
- **Failure scenario:** `cMeetingDay` 2027-05-10 (future), `cQuarterDay` 2026-11-05 (past) →
  fetch due → page lists the next quarterly date but no AGM row yet → `cMeetingDay` becomes
  1970-01-01, persisted via `updateDates`, re-fetch throttled for 7 days. Latent while
  finanzen.net answers 403.
- **Suggested fix:** when a fetched field is 0, keep the stored value if it is still a valid
  future date; only write `DATE.ISO` over a past or invalid one.
- **Status:** fixed in `7ef76c2` — `fetchedOrKept` keeps a stored future date; 2 regression tests (the first fails without the fix)

### R2-2 — Low — Esc / scrim still hides the busy overlay (round-1 F2 incomplete)
- **Files:** `components/dialogs/DeleteAccountConfirmation.vue`, `ImportDatabase.vue`,
  `ExportDatabase.vue`, `DeleteBookingType.vue`, `FadeInStock.vue`, `BaseDialogForm.vue`
- **Issue:** Vuetify's `useProxiedModel` treats a model as controlled only with both
  `modelValue` *and* an `onUpdate:modelValue` listener. A one-way `:model-value` leaves the
  overlay uncontrolled: Esc / scrim click sets its internal state to false. `5e79d5b` did fix the
  guard (`isLoading` is no longer written, OK/Cancel stay disabled), but not the overlay itself.
- **Failure scenario:** Esc during an import or delete → spinner and scrim vanish while the
  operation keeps running; the fields underneath become editable, and edits there are ignored
  or reset.
- **Suggested fix:** `persistent` on all six busy overlays.
- **Status:** fixed in `a3c017d` — `persistent` on all six overlays, comments updated

### R2-3 — Low — Company table parses stored dates with `new Date(str)`
- **File:** `views/CompanyContent.vue:73, 439, 444`
- **Issue:** after `bc55c0f` (UTC formatting), a non-`YYYY-MM-DD` value (e.g. an imported
  `"2024-05-15T00:00:00"`, parsed as *local* midnight) shows one day early east of UTC;
  `new Date("2024-02-31")` rolls over instead of being rejected. `validateStock` does not
  enforce the format for `cMeetingDay`/`cQuarterDay`.
- **Suggested fix:** the guard the other views use: `isValidISODate(x) && x !== DATE.ISO`, then
  `d(utcDate(x), "short")`.
- **Status:** fixed in `cbc0796` — `isValidISODate` + `utcDate`, as in the other views

### R2-4 — Low — an empty Symbol field says "Name is required"
- **File:** `components/dialogs/forms/StockForm.vue:32`
- **Suggested fix:** a `validators.symbolRules.required` message (de/en).
- **Status:** fixed in `672d1bf` — new `validators.symbolRules.required` ("Symbol ist erforderlich" / "Symbol is required")

### R2-5 — Low — booking-type length message counts differently from the counter
- **Files:** `forms/BookingTypeForm.vue:87-90`; `validationAdapter.ts:35, 107`
- **Issue:** `stringLength` measures after `cleanString` removes *all* whitespace; the counter
  (`:counter="32"`) shows raw length. A 40-character name with 9 spaces is accepted while the
  counter is red.
- **Suggested fix:** say so in the message ("2 to 32 characters, not counting spaces").
- **Status:** fixed in `48fe32e` — message now "2 bis 32 Zeichen (ohne Leerzeichen)" / "2 to 32 characters, not counting spaces"

### R2-6 — Low — comments contradict the code
- `src/domain/logic.ts:169-170` and `:384-385` still call `MINIMUM_THRESHOLD` float residue,
  contradicting the round-1 decision (F6) recorded in `constants/core.ts` — an invitation to
  "fix" it again.
- `src/adapters/ui/plugins/vuetify.ts:~147` says success is `#008000`; all six themes use
  `#90EE90` since `e2dec69` (deliberate).
- **Status:** fixed in `92bb9db` — both `logic.ts` comments point to the PORTFOLIO decision; `vuetify.ts` notes the deliberate `#90EE90` change and that the old contrast reasoning no longer holds

### R2-7 — Low — doc drift from round-1 `64b8215`
- `src/app/usecases/README.md:1013` still shows `buildModernImportPlan({backup, activeId})`.
- **Status:** fixed in `8e96cb2`

## Suspicions without a concrete failure scenario (not fixed)
- `useOnlineStockData.ts:124/136`: the page generation is bumped before the "no requested ids
  resolved" bail-out; no current caller passes unresolvable ids.
- UpdateStock saving meeting/quarter dates while a date refresh is in flight: `updateDates` merges
  after it (last writer wins on those three columns).
- `assertNoNewOversell` is read-then-write without a transaction; dialog guards serialize submits.
- `updateBookingTypeUsecase` could re-role a protected type; the form has no role control.
- StockForm ISIN fetch resolving during `validate()`; AccountForm 400 ms favicon debounce.
- `submitGuard`: a rejecting `feedbackWarning` escapes (`isLoading` still reset).
- fetchDateData unresolved search redirect; goyax tier-1 date pick-up; acheck `"1.234"`
  detection; wstreet fetch status flags on total failure — markup unknown / cosmetic.
- Buy 1, Sell 1.05 (allowed by the intended 0.1 tolerance), Buy 1: invested and FIFO lots
  disagree by the tolerated 0.05 shares — consequence of the F6 decision, not a new bug.

## Checked and confirmed correct (round-1 fixes)
- `668d81e` FIFO lots: terminates, no sale newly shown as "cost unknown", lot sum now matches
  `findOversoldSaleIds`' running holding.
- `4c6d0ef` `updateDates`: one readwrite transaction, no early auto-commit, `validateStock`
  whitelist keeps every column, blank ISIN/symbol still stripped, deleted row skipped; page
  generation re-check correct on all early-return paths.
- `f7081f3`: every provider hands dot decimals (incl. tgate `toString()` exponents) to the
  `"en"` parse.
- `0ecc48b`: correct for its branch (the sibling "2 tables, no rows" case is R2-1).
- `bc55c0f`: no `"long"` format, `toLocale*` or `Intl.DateTimeFormat` use; every other `d()`
  goes through `utcDate` (CompanyContent is R2-3).
- `64b8215`, `7cd4b62`, `367d1ae`, `d197bcf`: correct; removed CSS classes not built dynamically.

## Verification
- After the fixes: `npm run check` green — `test:unit` 1012/1012 (2 new), `test:typescript`,
  `lint`, `lint:i18n`; de/en parity 327/327 keys, 0 placeholder mismatches.

## Coverage gaps / caveats
- Static reading only. `test:e2e` not run by me (user ran 34/34 green after round 1).
- `i18n-lint.mjs` cannot see dynamically-built keys.
