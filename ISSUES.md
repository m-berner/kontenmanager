# ISSUES — review of the database layer, 2026-12-23

## Scope & method

- **The question:** what is the app's database like, and can it be improved?
- **Branch and commit:** `dev-810` at `7e54daf`.
- **Read in full:** everything in `src/adapters/driven/database/`, the use cases that write to
  it (`accounts.ts`, `bookings.ts`, `bookingTypes.ts`, `stocks.ts`, `restore.ts`,
  `backup/*.ts`), and the record validators.
- **Read in part:** the import dialog's rollback, the startup path in `appAdapter.ts`, and the
  database unit tests.
- **Not run:** no tests, and nothing was reproduced in a browser. Firefox behavior is taken
  from MDN.
- **Tags:**
  - **Verified:** confirmed in the code or with grep.
  - **Reasoned:** follows from the code or from MDN, but was not reproduced.

## Verdict

The database is in good shape. The four stores suit the data, related writes share a
transaction, and import has a rollback. I found no bug that corrupts data in normal use.

The most useful improvements concern **keeping the data safe** (D1, D2) and **explaining a
refused export** (D3). The rest is cleanup or preparation for the next schema change.

## Summary

| #  | Severity | Tag      | Area                                  | Finding                                                                      |
|----|----------|----------|---------------------------------------|------------------------------------------------------------------------------|
| D1 | Medium   | Reasoned | `manifest.json`, startup              | The browser may evict the database: persistent storage is never requested    |
| D2 | Low      | Reasoned | `transactionManager.ts`               | A write reported as saved can be lost in a power failure or OS crash         |
| D3 | Low      | Verified | `backup/export.ts`                    | A refused export does not say which records are at fault                     |
| D4 | Low      | Reasoned | `backup/import.ts`, startup           | A crash during import can leave the active account pointing at nothing       |
| D5 | Low      | Verified | `connectionManager.ts`                | After an unexpected close, the app does not reconnect                        |
| D6 | Info     | Verified | `migrator.ts`                         | A version bump cannot change the indexes of an existing store                |
| D7 | Info     | Verified | `migrator.ts`, `constants/core.ts`    | Six unused indexes, two misleading index names and an outdated field list    |
| D8 | Info     | Verified | `tests/unit/.../database/`            | Unit tests never run against a real IndexedDB implementation                 |
| D9 | Info     | Reasoned | `transactionManager.ts`               | The "writes may have been committed" log also appears after a clean abort    |

**Status (2026-12-23): all nine fixed**, one commit each, with lint, i18n lint, type check and all
unit tests green each time (e2e not run). The details below describe the code before the fixes.

- **D1:** `be1a273`. The `unlimitedStorage` permission, plus `navigator.storage.persist()` at startup.
  Still to check in Firefox: that `navigator.storage.persisted()` returns `true`.
- **D2:** `1b8d518`. Writes are strict; only the re-fetchable stock dates stay relaxed.
- **D3:** `93f0489`. The error lists up to ten affected records with date, company or name.
- **D4:** `3a10226`. Startup switches to the first account when the stored one does not exist.
- **D5:** `6ad667a`. The app reopens the database once, but never creates a new one in its place.
  If that fails, a permanent alert says so.
- **D6:** `267e286`. One schema table; every upgrade brings existing stores in line with it.
- **D7:** `3becded`. Six indexes removed with schema 31, and the field list corrected. An older
  build can no longer open the database or import a backup from schema 31.
- **D8:** `9605ae0`. Tests on `fake-indexeddb`, including the upgrade from schema 30.
- **D9:** `eb00505`. The error is logged only when the writes really were committed.

## Details

### D1 — persistent storage is never requested (Medium, Reasoned)

All accounts, bookings and stocks exist only in this IndexedDB database. By default, browser
storage is "best effort": when disk space runs low, Firefox may delete the least recently used
origins' data. Storage marked persistent is skipped.

- `manifest.json:23` requests `downloads`, `notifications`, `storage` and `tabs`, but not
  `unlimitedStorage`.
- Nothing in `src/` uses `navigator.storage`.

The chance is small, but the loss would be total: everything since the last export. The
30-day backup reminder limits the damage but does not prevent it.

**Suggestion:** add the `unlimitedStorage` permission. According to MDN, it lets a Firefox
extension create a persistent IndexedDB database without a prompt. Also call
`navigator.storage.persist()` at startup and log the result, because the database already
exists for current users. Check in Firefox that `navigator.storage.persisted()` then returns
`true`, and whether the new permission prompts users on update.

### D2 — writes use relaxed durability (Low, Reasoned)

`transactionManager.ts:117` calls `transaction(stores, mode)` without options. Since Firefox
40, `complete` fires once the data has been handed to the operating system, not once it is on
disk. After a power failure or OS crash at that moment, a booking the app reported as saved
can be missing. The transaction is lost as a whole, so the data stays consistent.

**Suggestion:** pass `{durability: "strict"}` for `readwrite` transactions. MDN recommends it
where losing data matters more than speed. Firefox supports it since 126, and the manifest
already requires 150. The app writes rarely, so the cost should not be noticeable; the
quote refresh (`stockRepository.updateDates`) could stay relaxed because its data can be
fetched again.

### D3 — a refused export does not name the faulty records (Low, Verified)

The export rightly refuses inconsistent data, but discards what it found:

- `backup/export.ts:86` throws `EXPORT_DATABASE.A` ("Export validation failed") without the
  counts in `issues`.
- `backup/export.ts:117` throws `EXPORT_DATABASE.B` ("Export integrity check failed") without
  `verification.errors`, which holds precise messages such as "Booking 17 has a negative
  count".

A user in this state cannot make a backup and has no hint what to fix. `healthCheck()` could
tell them, but it is deliberately not connected to the UI. The use cases guard against
creating such data, so this should be rare. It can still come from older builds or from an
import, which no longer checks integrity.

**Suggestion:** pass `issues` and `verification.errors` as error context, and show the
affected records in the message, as the oversold check at lines 95–105 already does.

### D4 — a crash during import can leave an invalid active account (Low, Reasoned)

`backup/import.ts:194` saves the new active account id **before** `atomicImport` at line 198.
Normal errors are handled: the `catch` block restores the old id. If the browser or tab dies
between the two steps, the old database remains, but the stored id comes from the backup.

Startup does not check that the id exists. `appAdapter.ts:306` loads the records for that id
and finds none, so the app looks empty until the user picks an account. No data is lost, but
it looks as if it were. `deleteActiveAccountUsecase` has the same gap in the other order.

**Suggestion:** at startup, if accounts exist but none has the stored id, switch to the first
one and save that. This covers both cases, and any other cause of a stale id.

### D5 — no reconnect after an unexpected close (Low, Verified)

When the browser closes the connection itself, for example after a storage error, `onclose`
in `connectionManager.ts:46` clears the handle and logs a warning. Only startup calls
`connect()`, so every later write fails until the page is reloaded. The user learns of it
only on the next save, as "Database connection failed", with no advice to reload.

A version change is handled better: it shows a permanent alert explaining what to do.

**Suggestion:** try `connect()` once when the handle is missing, before starting a
transaction. Do not do this after a version change, where the closed connection is intended.
Alternatively, show the same kind of permanent alert as for a version change.

### D6 — a version bump cannot change existing stores (Info, Verified)

`createStores` creates indexes only together with their store. If `CURRENT_VERSION` becomes
31 with a new index, new installations get it and existing databases do not, although both
then report version 31. The first query on that index would fail for existing users only.

Dropping the old data migrations was a deliberate decision, and `constants/core.ts` says a
future change needs its migration written anew. This is the trap to remember at that point.

**Suggestion:** at the next schema change, describe the indexes in one table and have the
migrator compare it with `store.indexNames`, using the store from the upgrade transaction.
Then add what is missing and delete what is obsolete.

### D7 — unused indexes, misleading names, outdated fields (Info, Verified)

- **Unused by the app:** `bookings_k1` (date), `bookings_k2` (booking type), `stocks_uk1`
  (ISIN), `stocks_uk2` (symbol), `stocks_k1` (faded out) and `stocks_k2` (first page). The two
  bookings indexes only serve `findByDate` and `findByBookingType`, which only tests call.
  Every write maintains all six. At this data size the cost is negligible.
- **Misleading names:** `stocks_uk1` and `stocks_uk2` read like unique keys but are not
  unique. The real ones are `stocks_uk3` and `stocks_uk4`.
- **Outdated field list:** `INDEXED_DB.STORE.STOCKS.FIELDS` lists `cName`, `cCount`,
  `cBuyValue`, `cBuyDate` and `cRate`, which `StockDb` does not have, and lacks `cAskDates`,
  which it does.

**Suggestion:** the field list can be corrected at any time without a schema change. Remove
the indexes only together with D6.

### D8 — no unit test uses a real IndexedDB (Info, Verified)

The database unit tests use handwritten mocks. In `migrator.test.ts`, `createIndex` is an
empty mock, so the tests cannot show whether a unique index rejects a duplicate, whether an
aborted import leaves the old data in place, or whether a refused upgrade leaves the database
untouched. Only the e2e tests touch a real database, and they cover a few main workflows.

**Suggestion:** add `fake-indexeddb` as a dev dependency and a small set of tests for exactly
these guarantees: unique IBAN and ISIN per account, rollback of a failed import, account
deletion across all stores, and the upgrade from the current version.

### D9 — misleading log after a clean abort (Info, Reasoned)

If a transaction aborts by itself, for example because the disk is full or a timeout fired,
the `catch` block at `transactionManager.ts:161` calls `tx.abort()` again. That throws, and
the log says "abort failed — writes may have been committed", although nothing was written.
This only affects the log, but it would mislead anyone investigating a failed save.

**Suggestion:** remember in `onabort` that the transaction was aborted, and skip the second
`abort()` in that case.

## Checked and found good

- **Atomic writes:** account creation with its booking types, account deletion across all four
  stores, import, and undo each run in one transaction.
- **Import:** clears and refills all stores in one transaction, after taking a snapshot of all
  accounts, not just the active one.
- **Export:** reads all stores in one transaction and verifies the exact text it writes.
- **Blank IBAN, ISIN and symbol:** left out of the record, so they cannot collide on the
  unique indexes. This holds for both saving and importing.
- **Background date updates:** `updateDates` re-reads the row inside its transaction, so it
  cannot overwrite a newer edit.
- **Version conflicts:** a database that is too new or too old is explained to the user and
  left unchanged.
- **Checks before a write** (oversold sales, "stock still has bookings") run outside the write
  transaction. Two tabs could get around them, but the app allows only one tab.
- **API that only tests use** (batch builder, health check, `countByAccount`): a documented
  decision in `database/README.md`, so not listed as a finding.

## Sources

- [MDN: Storage quotas and eviction criteria](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
- [MDN: manifest permissions, `unlimitedStorage`](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/permissions)
- [MDN: `IDBDatabase.transaction()`, `durability`](https://developer.mozilla.org/en-US/docs/Web/API/IDBDatabase/transaction)
- [MDN: `IDBTransaction`, Firefox 40 durability change](https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction)
