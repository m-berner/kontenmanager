# Undo a Deletion — File-by-File Walkthrough

After a booking, a company (stock) or an account is deleted, a toast at the bottom of the
page says what was deleted and offers **Undo** for 10 seconds. Clicking it puts the
deleted records back with their original ids. This closes W4 in `/ISSUES.md`.

The deletion itself is unchanged and still asks for confirmation first; see
[Delete Booking](delete-booking.md), [Delete Stock](delete-stock.md) and
[Delete Account](delete-account.md).

## Quick file map

| Layer         | File                                                                                   | Role                                                                     |
|---------------|----------------------------------------------------------------------------------------|--------------------------------------------------------------------------|
| Offer         | `/src/adapters/ui/composables/useMenu.ts` (booking, stock)                             | Offers the undo with the record the delete returned                      |
| Offer         | `/src/adapters/ui/components/dialogs/DeleteAccountConfirmation.vue` (account)          | Same, with everything the account delete cascaded to                     |
| State         | `/src/adapters/ui/stores/undo.ts` (`useUndoStore`)                                     | Holds the one pending undo, expires it, hands it out once                |
| Toast         | `/src/adapters/ui/components/UndoSnackbar.vue` (mounted in `AppIndex.vue`)             | Shows the message and the Undo button, reports a failed restore         |
| Usecases      | `/src/app/usecases/bookings.ts`, `stocks.ts`, `accounts.ts` (`restore…Usecase`)        | Check that the restore still fits, then write it                         |
| Write         | `/src/app/usecases/restore.ts` (`insertWithOriginalIds`)                               | One transaction of `add`s via `databaseAdapter.atomicImport`             |
| Withdrawal    | `/src/adapters/ui/components/dialogs/ImportDatabase.vue` (`onBeforeWrite`)             | An import withdraws a pending undo before it writes                      |

## Step by step

### 1. The delete returns what it removed

Each delete usecase now returns the stored records it removed, read from the repository
before the delete (not from the Pinia store, whose stock rows carry RAM-only `m*` quote
fields that must not be written back):

- `removeBookingUsecase` → `{deleted: BookingDb | null}` (`null` when it was already gone)
- `removeStockUsecase` → `{status: "deleted", deleted: StockDb | null}`
- `deleteActiveAccountUsecase` → `{newActiveAccountId, deleted: RecordsDbData}`: the
  account plus its bookings, booking types and stocks, read with `getAccountRecords` just
  before the cascade.

### 2. The offer

The caller passes a message and a closure to `useUndoStore().offer()`. The toast replaces
the former "deleted" alert: `AlertOverlay` is modal, and its scrim would have covered the
Undo button.

The store keeps **one** offer. A new delete replaces it, it expires after
`UNDO_DURATION_MS` (10 s), and `take()` clears it before handing out the closure, so a
double click cannot restore the same records twice.

### 3. Clicking Undo

`UndoSnackbar.vue` takes the closure and runs it. A rejection is reported through
`alertAdapter.feedbackError`.

### 4. The restore usecases

Each one checks first, then writes, and writes nothing if a check fails:

| Usecase                  | Refused with `xx_undo_conflict` when …                                      | Also refused when …                                            |
|--------------------------|------------------------------------------------------------------------------|----------------------------------------------------------------|
| `restoreBookingUsecase`  | its id is taken, its booking type is gone, its stock (if any) is gone       | it would now oversell a stock (`xx_oversold_sale`, as a save) |
| `restoreStockUsecase`    | its account is gone; its id or ISIN/symbol is taken (ConstraintError)       |                                                                |
| `restoreAccountUsecase`  | its id is taken; its IBAN is taken (ConstraintError)                         |                                                                |

The write is `insertWithOriginalIds`: one `atomicImport` transaction of `add` operations,
never `put`. `put` would silently overwrite whatever now holds the id; `add` fails on it
and the whole transaction rolls back. Keeping the ids is what keeps the references
between the records (booking → stock, booking type, account) intact without rewriting
them. A ConstraintError from IndexedDB is mapped to `xx_undo_conflict`; any other database
error passes through unchanged.

Once its checks have passed, `restoreBookingUsecase` first shows a hidden company again if
it holds shares with the restored booking, as in [Add Booking](add-booking.md) §6, step 6.

After the write:

- **Booking, stock:** added to the store only when its account is the active one (the store
  holds no other account's records); `clearStocksPages()` either way.
- **Account:** added to the accounts store, made the active account again
  (`setActiveAccountIdPersisted`), and its records loaded with `records.init`. If only that
  switch fails, the account is restored and listed, the previous account stays active, and
  the error is reported.

### 5. When the offer is withdrawn early

An import replaces every store, so an undo of a deletion made before it would write old
rows into the new data. `ImportDatabase.vue` passes `onBeforeWrite: () => undo.dismiss()`
to the import controller, which calls it once the import is confirmed and about to write.

## Sequence diagram

```mermaid
sequenceDiagram
    actor U as User
    participant UM as useMenu.ts
    participant US as undo store
    participant SB as UndoSnackbar.vue
    participant UC as restoreBookingUsecase
    participant DB as IndexedDB
    participant St as bookings store

    U->>UM: delete booking (confirmed)
    UM->>US: offer("Booking deleted", restore)
    US-->>SB: current = {message}
    alt within 10 s
        U->>SB: click Undo
        SB->>US: take()
        US-->>SB: restore (offer cleared)
        SB->>UC: restoreBookingUsecase({booking})
        UC->>DB: checks (id free, type and stock exist, no new oversell)
        opt company hidden, but holds shares with this booking
            UC->>DB: stocks.save({...stock, cFadeOut: 0}) — also updated in the stocks store
        end
        UC->>DB: atomicImport([add booking])
        UC->>St: add(booking) if its account is active
    else timeout, new delete, or import
        US-->>SB: current = null
    end
```

## Related documents

- [Delete Booking](delete-booking.md) · [Delete Stock](delete-stock.md) · [Delete Account](delete-account.md)
- [Alerts popup](alerts-popup.md): why the toast is not an `AlertOverlay` alert
- `/tests/unit/adapters/ui/stores/undo.test.ts`, the `restore…Usecase` tests next to each usecase
- `/tests/e2e/dialog-actions.spec.ts` — `deleteBooking: Undo in the toast restores the booking (W4)`,
  `deleteAccountConfirmation: Undo restores the account and everything it held (W4)`
