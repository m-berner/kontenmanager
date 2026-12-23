# ISSUES — second review of the database layer, 2026-12-23

**Status: all three findings are fixed**, one commit each: E1 `c085f37`, E2 `cf53b75`, E3 `bdb8bed`
(its two code comments were corrected with E1). The text below describes the state before the
fixes. The two checks by hand at the end are done too.

The first review (D1–D9) is fixed. Its text is in git: `git show ef81506:ISSUES.md`.

## Scope & method

- **The question:** after the D1–D9 fixes, is there more to fix in the app's database?
- **Branch and commit:** `dev-810` at `83b32ec`. Report only; no code was changed.
- **Focus:**
  - whether the D1–D9 fixes hold up, above all the new reconnect (D5) and schema 31 (D7);
  - whether the app can save anything its own export would then refuse;
  - who opens and closes the connection.
- **How it was checked:** by reading the code, with a temporary test on `fake-indexeddb` (since
  deleted), and with a small test page in the installed Firefox 162. The app itself was not
  run in Firefox, and the e2e tests were not run.

## Verdict

The database is in good shape, and only small things are left. One is a real bug, though a
rare one (E1). The others are a missing safeguard (E2) and outdated documentation (E3). None
of them damages stored data in normal use.

| #  | Severity | Area                             | Finding                                                                 |
|----|----------|----------------------------------|-------------------------------------------------------------------------|
| E1 | Low      | `views/AppIndex.vue`             | A navigation that never leaves the page cuts the app off from its data  |
| E2 | Info     | `usecases/bookings.ts`           | A booking can be saved with a booking type or stock that does not exist |
| E3 | Info     | `src/README.md`, code comments   | Some descriptions of the database no longer match the code              |

## Details

### E1 — the database stays closed when the page is not left after all (Low)

`AppIndex.vue:327` closes the database on `beforeunload`. That event means "the page is about
to be left", not "the page was left". If the navigation then does not happen, the app stays
open without a database.

**When it happens:** the user starts loading another address in the app's tab and cancels it,
or the address turns out to be a download or returns no content.

**Effect:** every save fails with "Database connection failed" until the page is reloaded. The
reconnect from D5 does not help: it reacts to the browser closing the connection, not to the
app closing it itself. No permanent alert appears either.

**Checked:** on a test page in Firefox 162, a link to an address without content fired
`beforeunload`, the page stayed, and its database was closed. The adapter then rejects every
access with "Database is not connected" and stays that way. The `mailto:` link in the footer
was suspected too, but did **not** fire the event.

**Suggestion:** remove the `beforeunload` handler. The browser closes the connection itself
when the page goes away, and lets transactions that are already committing finish.
`disconnect()` can stay for the tests. The alternative, `pagehide`, has its own problem with
the back/forward cache, which the comment above the handler describes.

### E2 — booking type and stock are not checked on save (Info)

`addBookingUsecase` checks the account, the date and overselling, but not that the booking type
and the stock exist. `updateBookingUsecase` does not check them either. In the test, a booking
with an unknown booking type and an unknown stock was saved without complaint.

Such a booking makes the export refuse the **whole** database. That is the very reason the code
gives for checking the account at this point. Undoing a deletion (`restoreBookingUsecase`)
already checks both.

**Not reachable today:** the form accepts only entries from its lists, and types and stocks that
are in use cannot be deleted. This is a safety net for future callers, not a current bug.

**Suggestion:** move the two checks from `restoreBookingUsecase` into a shared function and call
it when adding and updating as well.

### E3 — outdated descriptions (Info)

- `src/README.md:534` and the import section (step 4) name `executeBatch()` as the way an
  import is written. It is `atomicImport()` / `executeAtomic()`; only tests call
  `executeBatch()`.
- `src/README.md`, "Booking-type roles", says a backup booking type without a valid role is
  rejected on import. Since 2026-12-20 the import no longer checks this and stores the type as
  `other`; the export is what refuses it.
- `connectionManager.ts:214` attributes the `beforeunload` handler to `HomeContent`. It lives
  in `AppIndex`.
- `AppIndex.vue:323` says only startup ever connects. Since D5, the connection manager also
  reconnects. This comment goes away with E1.

## The D1–D9 fixes, rechecked

- **Reconnect (D5):** after a forced close, the connection was back without user action. After
  the database had been deleted, no empty one was created, and the loss was reported.
- **Schema 31 (D6, D7):** the permanent tests upgrade a version 30 database without losing a
  record, and accept a version 30 backup.
- **Undo:** restoring a record whose ID is taken is recognized as a conflict on a real
  IndexedDB implementation too, not only in mocks.
- **Speed:** importing 20,000 bookings took about 0.35 s in the test, in memory. Firefox also
  writes to disk, so it will be slower there, but nothing here calls for optimization.
- **Forms against export rules:** amounts, share counts, dates and names that the forms accept
  also pass the export's checks.

## Checked by hand in Firefox

Both checks left open by D1 are done, on 2026-12-23 with version 2026.810:

- `await navigator.storage.persisted()` in the console of the app's page returns `true`, so
  Firefox does not delete the database on its own when disk space runs low.
- Firefox does not ask for approval of `unlimitedStorage`, neither on install nor on update,
  and does not list it under the extension's permissions. Firefox 162 itself counts it among
  the permissions that need no prompt. It is visible in the manifest (`about:debugging`).
