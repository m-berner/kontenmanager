# ISSUES — improvement and simplification candidates, 2026-12-20 (round 3)

## Scope & method

- **The question:** what should still be improved or simplified in the app? This is not a bug
  hunt. Every item below is about the size, duplication or dead surface of the code.
  None of them changes what the user sees, except S8.
- **Branch and commit:** `dev-809` at `0d904f8`, read inline with no subagents.
- **Read in full or in large parts:**
  - `adapters/driven/appAdapter.ts`
  - `adapters/ui/stores/settings.ts` (lines 134–642)
  - `adapters/ui/validationAdapter.ts` (the rule factories and the adapter object)
  - `BookingForm.vue` (the amount rows) and `CreditDebitFieldset.vue`
  - the fee and tax sums in `domain/logic.ts`, and the date helpers in `domain/utils/utils.ts`
- **Swept across all of `src/`:**
  - a script that lists every exported `function`/`const` referenced only in its own file;
  - a reference count for each `useDialogGuards` helper;
  - a comment-density count.
- **Not read:** most of the other ~170 files, including the views, the fetch providers, the
  database layer and the usecases. This register is a sample, not a full survey.
- **Tags:**
  - **Verified:** the claim was checked with grep or by reading the code.
  - **Judgment:** the item is a design opinion, and you should decide on it.

## Summary

| #  | Size   | Tag      | Area                                  | Candidate                                                                       |
|----|--------|----------|---------------------------------------|---------------------------------------------------------------------------------|
| S1 | Medium | Verified | `stores/settings.ts`                  | Each of the 15 settings is spelled out in 4 places; drive it from one table      |
| S2 | Small  | Verified | `composables/useDialogGuards.ts`      | `withRetry`, `withLoading`, `validateForm` have no callers                       |
| S3 | Small  | Verified | `BookingForm.vue`, `CreditDebitFieldset.vue` | The same pair of amount-rule lambdas is passed 6 times                    |
| S4 | Small  | Verified | `driven/appAdapter.ts`                | 3 identical `process*Info` functions; `reset()` only called by its test          |
| S5 | Small  | Verified | `stores/settings.ts`                  | `setActiveAccountId` has no caller (its own comment says so)                     |
| S6 | Large  | Judgment | all of `src/`                         | A third of all lines are comments, many narrating code that no longer exists     |
| S7 | Small  | Judgment | `validationAdapter.ts`, `container.ts` | The adapter object only re-exports ~20 free functions                           |
| S8 | Small  | Verified | `validationAdapter.ts`, `taskAdapter.ts` | Two English fallback texts outside vue-i18n                                   |

## Details

### S1 — the settings store repeats every setting four times (Medium)

`src/adapters/ui/stores/settings.ts` is 684 lines long. Each of its 15 settings appears in
four places:

1. a `ref` (lines 72–133);
2. a `syncFromStorage(...)` call in `init` (386–420);
3. an `applyStorageChange(...)` call in the `storage.onChanged` listener (431–475);
4. a one-line setter (483–642).

Each of these calls repeats both `BROWSER_STORAGE.X.key` and `BROWSER_STORAGE.X.value`.

**Proposal:** one table of `{ref, def: BROWSER_STORAGE.X}` entries, and loops for `init` and
the listener. The 15 setters could stay as thin wrappers, so the store's public API does not
change.

- **Benefit:** roughly 200 fewer lines.
- **Benefit:** a new setting can no longer be added to `init` and forgotten in the listener.
  Nothing checks that today; the two lists only match because they were kept in sync by hand.
- **Also:** the doc comment at lines 178–185 ("Compares two storage values for equality") has
  drifted. It now sits above `pendingEchoes` instead of `isSameStorageValue` (line 238).

### S2 — dead helpers in `useDialogGuards` (Small)

`withRetry` (line 197), `withLoading` (148) and `validateForm` (171) are defined, typed and
returned, but no file outside the composable references them. Only `submitGuard` and
`ensureConnected` are used.

`taskAdapter.withRetry` (`driven/taskAdapter.ts:18`) is reached only through the dead
`useDialogGuards.withRetry`. Removing the wrapper makes it dead too, unless something else
should start using it. Their unit tests would go with them.

### S3 — the amount rules are passed six times (Small)

`BookingForm.vue` (lines 176–226) passes this exact prop to each of its six
`CreditDebitFieldset`s:

```
:rules="[(v: number) => validationAdapter.amountRules(v, RULES),
         (v: number) => validationAdapter.amountRules(v, RULES)]"
```

`CreditDebitFieldset.vue:38-39` only uses it to call `rules[0](debit)` and `rules[1](credit)`.

**Proposal:** pass the message, for example `:amount-message="RULES"`, and let the fieldset
build both rules with `oneOfTwo` itself. That removes about 30 template lines and a prop type
that every caller has to fill in the same way.

### S4 — duplication and dead code in `appAdapter.ts` (Small)

- **Triplicated functions:** `processExchangeInfo`, `processIndexesInfo` and
  `processMaterialsInfo` (lines 254–318) are the same function three times. Only the target
  map and the log label differ. One `fillInfoMap(map, data, label)` would replace about 50
  lines.
- **Repeated literal:** `{exchanges: false, indexes: false, materials: false}` is spelled out
  in `fetchExternalData` 4 times (732, 737, 753, 777), plus once in `createDefaultStatus`.
  It could be one constant.
- **Dead `reset()`:** `reset()` (line 922) is called only by
  `tests/unit/adapters/driven/appAdapter.test.ts`. Its own comment says "Nothing invokes
  reset() today".
- **Tombstone comments:** two comment blocks describe the removed `getCurrencyFromLocale()`:
  the note on `AppAdapterDeps` (27–33) and the free-standing block at 172–186. A third
  comment, in `initializeDatabase` (381–387), explains a check that is no longer there.
  See S6.

### S5 — `settings.setActiveAccountId` has no caller (Small)

Its 37-line doc comment (lines 562–598) says "this setter has no caller today". It explains
why `TitleBar` must not use it, and says the setter is kept as the right entry point for some
future caller.

**Proposal:** delete it, and keep the one useful sentence (TitleBar has to write the setting
itself) at the TitleBar write site. If S1 is done, the setter could also simply fall out of
the table.

### S6 — comment volume, and comments about the past (Large, Judgment)

- **Volume:** 10,220 of the 31,123 lines in `src/` (33%) are comment lines. Several files are
  above 50%, for example `bookingSearch.ts`, `url.ts`, `companyQuoteLoader.ts`,
  `singleTabGuard.ts` and `utils.ts`.
- **About the past:** `used to`, `previously` or `no longer` appears 169 times. Many of these
  passages describe a former bug or removed code in detail. Examples: `appAdapter.getStatus`
  (937–971), `settings.applyStorageChange` (245–289) and `validationAdapter.countRules`
  (249–289).

Those passages hold rationale you asked to keep in the code (the 2026-08 decision). So the
proposal is **not** to strip them, but to shorten each one to the rule that still holds, and
to leave the story of the old bug to the commit message that fixed it.

For example, the 40-line `countRules` comment could shrink to about 4 lines: "Vuetify passes
the raw string from `type="number"`, so accept numeric strings; reject `""` before `Number()`
turns it into 0."

This is the largest simplification available, but it touches nearly every file and needs
your decision on how far to go. A sensible first step is the tombstones that describe code
that no longer exists (S4's two, plus whatever a `grep -n "is gone\|was removed\|used to live"`
turns up).

### S7 — `createValidationAdapter` is only a re-export (Small, Judgment)

`validationAdapter.ts:473-496` builds an object out of about 20 module-level functions. That
object reaches the forms only through `container.ts`/`useAdapters()`. Unlike the driven
adapters, it holds no state and wraps no I/O, so the container gives tests nothing to swap.

The forms could import the rule factories directly. The case for keeping the object is
uniformity: every adapter comes through the container. I'd lean towards keeping it unless the
container is touched for another reason.

### S8 — English fallback texts outside vue-i18n (Small)

- **Validation fallback:** `validationAdapter.ts`'s `fromDomain` (around line 469) returns the
  literal `"Invalid"` when a domain error code has no message in the map. Vuetify shows it as
  the field error, in English even in the German UI.
- **Connection message:** `taskAdapter.ensureConnected` (line 86) defaults its message to
  `"Database is not connected"`.

Both are only fallbacks, and the second appears to be dev-facing. Either give them a
translated key, or make a missing code a type error so the fallback cannot be reached.

## Checked and left alone

- **Fee and tax sums:** `calculateSum{All,}{Fees,Taxes}` (`logic.ts:506-546`) is four
  one-liners over `sumAll`/`sumByYear`. They are already as small as they get, and the
  bookings store uses all four.
- **Date helpers:** `isoDateKey`, `isoSortKey`, `parseISODateParts` and `utcDate`
  (`utils.ts:337-526`) form a hand-written ISO parser. It looks heavy, but it validates the
  real calendar (leap years, month lengths) in one pass, and every exported helper has
  callers.
- **Import foreign-key check:** `findReferentialIssues` is still used by the import validator
  (`validateForeignKeys`), the export self-check and the health checker. Dropping the import
  integrity checks in `fa29157` did not orphan it.
- **Test-only exports:** the remaining exports that only their own module and the tests use
  are deliberate test seams. They are `ECB_DAILY_URL`, `parseEcbRates`, `ecbPairRates`,
  `MAX_CONCURRENT_PER_HOST`, `UNDO_DURATION_MS`, `parseOnvistaDates`, `getSeparators`,
  `isCurrencyPair`, `HIGHLIGHT_NAME_CLASS`, `hasReferentialIssues` and
  `resetStoreTranslateWarningForTests`. Not dead code.

## Fix status (2026-12-20, same session)

- **S1, fixed.**
  - All 15 settings are now declared with `persistedRef(BROWSER_STORAGE.X)`, which registers
    each one in a single `persisted` list. `init` and the `onChanged` listener both loop over
    that list.
  - The unused `onChange` parameter of `applyStorageChange` and the drifted doc comment are
    gone.
  - A new test, "applies an external change to every persisted setting", checks the listener
    for all 15 keys.
- **S6, fixed.** History comments were cut down to the rule that still holds. The six worst
  files went first:

  | File                  | Lines before → after                |
  |-----------------------|-------------------------------------|
  | `appAdapter.ts`       | 1014 → 886                          |
  | `settings.ts`         | 684 → 487 (together with S1)        |
  | `validationAdapter.ts` | 498 → 379 (together with S7 and S8) |
  | `AppIndex.vue`        | 469 → 403                           |
  | `core.ts`             | 704 → 670                           |
  | `useMenu.ts`          | 477 → 428                           |

  Then the rest: 79 files, 1094 lines removed and 438 written. Each block keeps its rationale
  (why the code is the way it is) and drops how it used to be wrong. References to register
  ids of emptied ISSUES files (W4, W8, W14, F6, "round 42") were dropped too, since nothing
  resolves them any more. What still matches "used to", "previously" or "no longer" is
  present-tense text ("used to resolve", "the previously active account", "no longer
  exists").
- **S7, fixed.**
  - `createValidationAdapter` is removed. The four forms now import their rules directly.
    In `AccountForm`, the imports are aliased `createIbanRules`/`createSwiftRules` because the
    file already has computeds with those names.
  - The container, `createTestAdapters`, the container test and three docs were updated to
    match.
- **S8, fixed half; the other half was wrong.**
  - **Fixed:** `fromDomain` no longer falls back to `"Invalid"`. It now takes the field's own
    translated format message as the fallback.
  - **Wrong:** `taskAdapter.ensureConnected`'s `"Database is not connected"` never reaches the
    user. It only goes into the logged error; the alert shows the translated title and the
    message each dialog passes in. Left unchanged.
- **S2, fixed; the finding was partly wrong.**
  - **Wrong:** `withLoading` and `validateForm` are not dead. `submitGuard` uses both
    internally; they only have no callers outside the composable.
  - **Fixed:** `useDialogGuards` now returns only `isLoading` and `submitGuard`.
    `validateForm` stays private. `withLoading`'s operation-id `Set` and counter are replaced
    by setting `isLoading` directly in `submitGuard`, which already refuses to run twice at
    once.
  - **Removed:** `withRetry` (truly unused) together with `taskAdapter.withRetry` and its two
    error codes, `USE_DIALOG_GUARDS.B`/`C`.
- **S3, fixed.** `CreditDebitFieldset` builds both amount rules itself from the
  `validators.creditDebitFieldset.onlyOnePositive` message. The `rules` prop and its type are
  gone, and `BookingForm` no longer passes the six identical lambda pairs. A new `AddBooking`
  test checks that an amount with both a credit and a debit blocks the save and shows the
  message.
- **S4, fixed.**
  - `fillInfoMap(map, data, section)` replaces the three `process*Info` functions.
  - `noFetch()` replaces the five repeated `{exchanges: false, …}` literals.
  - `reset()`, its test, and the `records.clean`/`runtime.resetTeleport` members of
    `AppStores` (used only by `reset()`) are removed.
- **S5, fixed.** `settings.setActiveAccountId` is removed. While doing this, I found that
  `src/app/usecases/README.md` showed `settingsStore.setActiveAccountId` in three call trees,
  although the usecases call `setActiveAccountIdPersisted`. Those lines are corrected.
- **Second verification (after S2–S5):** `npm run check` passes, with 1290/1290 unit tests.
  That is 1299, minus the 10 tests of the removed code, plus the new `AddBooking` test.
  `test:e2e` was not run. For S2–S5 the specs to run are `dialog-actions.spec.ts` (the
  submitGuard loading flag and the booking amounts) and the happy path (app boot through
  `appAdapter`).
- **Verification:** `npm run check` passes (lint, i18n, type-check, 1299/1299 unit tests).
  `test:e2e` was not run. The specs the user should run are `dialog-actions.spec.ts` (the
  add/update forms touched by S7) and `options-page.spec.ts` (the settings store from S1).

## Suggested order

1. **The easy, safe deletions first:** S2, S5 and the dead `reset()` from S4. Each is one
   commit, removing the matching unit tests too.
2. **The mechanical deduplications:** S4's `fillInfoMap`, S3, and then S1, the biggest of the
   three. S1 should get its own commit, and the existing settings tests are the guard.
3. **The comment trim (S6):** in small per-directory commits, and only after you decide how
   far it should go.
4. **S7 and S8** whenever the files are touched anyway.
