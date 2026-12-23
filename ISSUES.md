# ISSUES — final review of the database, 2026-12-23

**Status: all three findings are fixed**, one commit each: F1 `bbaa56a`, F2 `91ef82f`, F3 `fa313e4`.
No database finding is open. The text below describes the state before the fixes; what was
verified afterwards is at the end.

The two earlier reviews of the same day are fixed. Their texts are in git:
`git show ef81506:ISSUES.md` (D1–D9) and `git show dec5cae:ISSUES.md` (E1–E3).

## Scope & method

- **The question:** does the database follow best practices, and does everything work?
- **Branch and commit:** `dev-810` at `dec5cae`. Report only; no code was changed.
- **Read in full:** connection, transactions, schema, repositories, batch writes and health check;
  the use cases for accounts, stocks, bookings, booking types, import and export; the import
  rollback, the record validators, the database part of startup and the single-tab guard.
- **Tested:**
  - the whole life of the data with the real use cases on `fake-indexeddb` (temporary test, since
    deleted);
  - the Back button with a small test extension in a throwaway profile of Firefox 162.
- **Not tested:** the app itself in Firefox, a disk that is really full, and a connection that
  Firefox itself closes. The e2e tests were not run.

## Verdict

The database follows the usual best practices for IndexedDB, and no way was found to lose or
damage data in normal use. **One real problem is left** (F1, Low): the Back button can bring back
an outdated second app tab. F2 and F3 are small improvements. With F1 fixed, no known database
problem remains. That is not proof that there are none.

| #  | Severity | Area                         | Finding                                                             |
|----|----------|------------------------------|---------------------------------------------------------------------|
| F1 | Low      | `entrypoints/app.ts`         | The Back button can bring back an old app tab next to the current one |
| F2 | Info     | `database/README.md`         | Two code examples are wrong, one of them risky to copy              |
| F3 | Info     | `transactionManager.ts`      | A full disk is reported only as "Transaction failed"                |

## Details

### F1 — the Back button can bring back an outdated app tab (Low)

Only one app tab may be open, because each tab keeps its own copy of the data.
`ensureSingleAppTab()` checks this when the app **starts**. When the user goes back to a page,
Firefox can show it from its back/forward cache instead: exactly as it was left, without starting
it again. The check then does not run.

**When it happens:**
1. In the app's tab, the user opens another website.
2. They open the app again from the toolbar. That creates a new tab, because the first one no
   longer shows the app.
3. They press Back in the first tab.

**Effect:** two app tabs are open, and the first shows the old data. Editing a stock, account or
booking there saves the whole record and overwrites newer changes from the second tab. The check
against selling more shares than are held is not affected; it reads the database.

**Checked:** with a test extension, the first tab came back from the cache in 6 of 6 runs, with
its old state and an open database connection. The app itself was not tested. The removed
`beforeunload` handler (E1) did not prevent the caching: with and without it, Firefox behaved the
same. It did close the database, though, so saving from such a tab used to fail. Since E1 it
succeeds, which makes this finding matter more.

**Suggestion:** reload the page when it comes from the cache. That starts the app again, with
current data and with the check:

```ts
window.addEventListener("pageshow", (event) => {
    if (event.persisted) window.location.reload();
});
```

### F2 — two wrong examples in the database README (Info)

- `src/adapters/driven/database/README.md:72` imports `INDEXED_DB` from `@/constants`. That folder
  does not exist; it is `@/domain/constants`.
- The example under "Health and Maintenance" calls `repairDatabase()` as soon as the check finds
  something. Repairing deletes records without asking, which the same README warns about further
  up. The example should only show the check, or ask first.

The app does not run either example.

### F3 — a full disk is not named as the cause (Info)

If a save fails because no storage space is left, the user sees only "Transaction failed", in
English. The data stays intact, since the transaction is undone as a whole, but the user does not
learn what to do.

**Checked:** with a simulated `QuotaExceededError` inside a write. The error text was
"Transaction failed", and nothing of the write remained.

**Suggestion:** recognize `QuotaExceededError` and show a translated message, such as "Not enough
disk space. Nothing was saved."

## Checked and found good

| Best practice                        | State                                                                       |
|--------------------------------------|-----------------------------------------------------------------------------|
| All-or-nothing writes                | Related changes share one transaction; a failed write leaves nothing behind |
| Safely on disk                       | Writes use strict durability; only refetchable dates are relaxed            |
| Protected from automatic deletion    | Persistent storage, confirmed in Firefox (`persisted()` is `true`)          |
| Schema changes                       | One schema table, applied on every upgrade; too old or too new is refused   |
| Indexes                              | Unique where needed (IBAN; ISIN and symbol per account)                     |
| References                           | Checked on save, delete, undo and export                                    |
| Lost connection                      | Reopened without user action, otherwise a permanent alert                   |
| Backup                               | Verified before it is written; a reminder appears when the last one is old  |

**Tested with two accounts, stocks, bookings, special characters and fractional shares:**
- Export and import into an empty database returned exactly the same content.
- Deleting and undoing a booking, and a whole account, restored exactly the same data.
- Deleting one account left the other one untouched.
- After an import, new records get new IDs that are not in use.
- The built-in health check found no problems.

## Verified after the fixes

In Firefox 162, in a throwaway profile with a small test extension:

- **F1:** with the reload in place, the old tab started again with current data in 6 of 6 runs.
- **Lost connection:** the app's own database code ran in the test extension. Firefox closed its
  connection three times; each time it was open again, the next save worked and no record was lost.
  After Firefox had deleted the data, the loss was reported and no empty database was created.
- **Storage:** `navigator.storage.persisted()` returned `true`.

F3 is covered by unit tests with a simulated error; a disk that is really full was not tried.

## Deliberately left as it is

- **Functions only tests use** (health check and repair, batch builder, counting): listed with
  reasons in the database README.
- **No data migrations:** decided on 2026-12-20, since both users have version 30 or later.
- **Import does not check the data again:** decided on 2026-12-20, since backups come only from
  this app and the export verifies them.
