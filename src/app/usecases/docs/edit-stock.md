# Edit Stock — File-by-File Walkthrough

This document traces what happens, file by file, when a user edits an existing stock. It
is the companion to [Add Stock](add-stock.md) — the entry point and pre-fill follow the
same row-menu pattern as [Edit Booking](edit-booking.md), and several update-only fields
appear that the add form never shows.

See also: [Add Stock](add-stock.md) · [Delete Stock](delete-stock.md)

## Quick file map

Everything in [Add Stock](add-stock.md)'s file map applies unchanged, plus:

| Layer            | File                                                        | Role                                                                                      |
|------------------|-------------------------------------------------------------|-------------------------------------------------------------------------------------------|
| Entry point      | `/src/adapters/ui/components/DotMenu.vue` (row action menu) | Renders the **Edit** row action on the CompanyContent stock table                         |
| Action wiring    | `/src/adapters/ui/composables/useMenu.ts` (`useMenuAction`) | Dispatches `updateStock`, opens the dialog with `runtime.activeId` set to the clicked row |
| Dialog component | `/src/adapters/ui/components/dialogs/UpdateStock.vue`       | Loads the existing record into the form, then saves it back                               |
| Usecase          | `/src/app/usecases/stocks.ts` (`updateStockUsecase`)        | Persists, updates the store, invalidates stock paging                                     |

## Step by step

### 1. Opening the dialog — from a row, not the header bar

Exactly the [Edit Booking](edit-booking.md) §1 pattern: the user opens a stock row's
`DotMenu` and clicks **Edit**, reaching `useMenu.ts`'s `executeAction`, which sets
`runtime.activeId = recordId` before dispatching to:

```ts
async updateStock() {
    openDialog("updateStock", true);
},
```

`UpdateStock.vue` has no prop or route param carrying the stock id — `runtime.activeId`
is the only channel, same as `UpdateBooking.vue`.

### 2. Mounting `UpdateStock.vue` — loading the record

`onBeforeMount` calls `loadCurrentStock()`:

1. `resetForm()` first.
2. Looks up `records.stocks.getById(runtime.activeId)`.
3. **Bails out on a failed lookup** — same defense-in-depth shape as
   [Edit Booking](edit-booking.md) §2, but with a more specific consequence than usual: a
   blank form's `id` stays `-1`, so `mapStockFormToDb`'s `data.id > 0` gate omits `cID`,
   `validateStock` rebuilds that as `cID: 0`, and `baseRepository.save()` reads `0` as
   "not an update" and inserts a duplicate stock. Meanwhile `records.stocks.update()`
   resolves that *same* `cID: 0` to the placeholder "no stock" sentinel (`createPlaceholderStock`, the blank option
   `BookingForm.vue`'s stock picker relies
   on) and **overwrites it** — destroying that blank picker option for the rest of the
   session, not merely no-op'ing the way a missing booking id would.
4. Fills `stockFormData` with `stockToFormData(currentStock)`
   (`/src/domain/mapping/recordToForm.ts`; round-trip tested), converting the two DB
   integer flags back to booleans explicitly:
   ```ts
   fadeOut: stock.cFadeOut === 1,
   firstPage: stock.cFirstPage === 1,
   ```
   This conversion matters because `Object.assign<T, U>` returns `T & U` without checking
   assignability *into* `T` — copying the raw `0`/`1` number straight across would have
   been silently accepted by TypeScript and left the checkbox bound to a number until the
   user's first click on it replaced it with a real boolean.

### 3. Editing — update-only fields appear

`UpdateStock.vue` mounts `StockForm.vue` with `:isUpdate="true"`, which reveals four
fields the add form never shows: meeting day, quarterly-report day, the fade-out
checkbox, and the first-page checkbox, plus the URL field. ISIN and symbol remain
editable, and their duplicate rules exclude the record's own id (`props.isUpdate ? stockFormData.id : undefined`) so
saving a stock with its own
unchanged ISIN doesn't flag itself as a duplicate of itself. Both rule sets are also wrapped
in `validationAdapter.acceptUnchanged`: a stored blank or malformed ISIN/symbol (import and
the repository accept both) passes as long as it is left unchanged, so such a stock stays
editable; a changed value is checked in full.

### 4. Clicking OK — same `submitGuard`, `errorContext: "UPDATE_STOCK"`

```ts
const stock = mapStockFormToDb(activeAccountId.value) as StockDb;
const previousIsin = records.stocks.getById(stock.cID as number)?.cISIN ?? "";
await updateStockUsecase({repositories, records: toRecordsPort(records), runtime}, {stock});
await alertAdapter.feedbackSuccess(t(...), t("components.dialogs.updateStock.messages.success"));
// refreshes only if the ISIN changed; bracketed by begin/endDownload +
// begin/endStockLoading, and a failure is only logged
await refreshQuoteIfIsinChanged({runtime, refreshOnlineData}, {
    previousIsin,
    nextIsin: stock.cISIN ?? "",
    stockId: stock.cID as number,
    page: runtime.stocksPage
});
```

Editing meeting/quarter dates, the URL or the flags doesn't change the live quote, so
there is no post-save refresh for those. **An ISIN correction is the exception:** the quote
belongs to the security the ISIN names, so `records.stocks.update()` drops `mMin`/`mValue`/
`mMax` when `cISIN` changed (otherwise the row kept showing the previous security's price,
and win/loss and the depot total were computed from it), and the dialog then fetches the
new security's quote for that one row, by id — the same isolated post-save refresh as
[Add Stock](add-stock.md), so a provider failure can't turn a committed save into an error.
The row id is unchanged, so `CompanyContent.onCurrentItems` would not re-fetch it on its own.
Both refreshes are `/src/adapters/ui/composables/stockQuoteRefresh.ts` (`refreshQuoteIfIsinChanged`
here, `refreshStockQuote` in Add Stock).

### 5. The usecase — `updateStockUsecase`

`/src/app/usecases/stocks.ts`'s `updateStockUsecase` is the simplest of the three stock
usecases:

```ts
export async function updateStockUsecase(deps, input: {stock: StockDb}): Promise<void> {
    await assertNotHidingHeldStock(deps, input.stock);
    const stock = resetDatesOnIsinChange(deps.records.stocks.items, input.stock);
    await deps.repositories.stocks.save(stock);
    deps.records.stocks.update(stock);
    deps.runtime.resetTeleport();
    deps.runtime.clearStocksPages();
}
```

`resetDatesOnIsinChange` handles an ISIN correction: the fetched meeting/quarter dates
belong to the previous security, like the quote fields `stocks.update` drops. It always
resets the `cAskDates` throttle, so the next quote load fetches the new security's dates,
and resets a meeting or quarter date only if the edit left it unchanged (a date the user
typed in during the same edit is kept). Without it, the old dates stayed on screen until
they passed, since `loadOnlineData` asks for dates only once one is past and the 7-day
throttle has run out.

`assertNotHidingHeldStock` refuses (`xx_hide_held_stock`) to hide a company whose shares are
held (0.1 or more): the depot value counts only the companies shown. The other direction is
in the booking usecases, see [Add Booking](add-booking.md) §6, step 6.

No guard on the account — an existing stock's `cAccountNumberID` was already validated when the stock
was created, and this form has no way to reassign it to a different account. The one
noteworthy invalidation is `clearStocksPages()`: editing `cFirstPage` or `cFadeOut` can
move this stock to a different page (the "first page" pinning and the passive/fade-out
partition are both paging inputs), so the freshness cache is cleared unconditionally on
every save, the same "cheap marker, invalidate regardless" reasoning documented for
[Edit Account](edit-account.md) §5.

## Sequence diagram

```mermaid
sequenceDiagram
    actor U as User
    participant DM as DotMenu.vue
    participant UM as useMenu.ts
    participant RT as runtime store
    participant DP as DialogPort.vue
    participant US as UpdateStock.vue
    participant SF as StockForm.vue
    participant DG as submitGuard
    participant FM as formMapper
    participant UC as updateStockUsecase
    participant Repo as stockRepository
    participant DB as IndexedDB
    participant PA as toRecordsPort
    participant St as stocks store
    participant QR as stockQuoteRefresh.ts

    U->>DM: click row → Edit
    DM->>UM: executeAction("updateStock", recordId)
    UM->>RT: activeId = recordId
    UM->>RT: setTeleport(updateStock, ok, visible)
    RT-->>DP: dialogName/dialogVisibility change
    DP->>US: mount <updateStock>
    US->>US: loadCurrentStock() — records.stocks.getById(runtime.activeId)
    US->>SF: provide populated stockFormData (:isUpdate=true)
    U->>SF: edit fields (meeting/quarter day, fadeOut, firstPage, URL)
    U->>DP: click OK
    DP->>US: onClickOk()
    US->>DG: submitGuard({formRef, operation})
    DG->>US: operation()
    US->>FM: mapStockFormToDb(accountId)
    FM-->>US: StockDb (with cID)
    US->>UC: updateStockUsecase({stock})
    UC->>UC: cFadeOut = 1 and shares held? → throw xx_hide_held_stock
    UC->>UC: resetDatesOnIsinChange(stocks.items, stock) — ISIN changed? reset dates + cAskDates
    UC->>Repo: stocks.save(stock)
    Repo->>Repo: validateStock(data)
    Repo->>DB: put(record)
    UC->>PA: stocks.update(stock)
    PA->>St: update(stock) — drops the quote fields if cISIN changed
    UC->>RT: resetTeleport() + clearStocksPages()
    US->>U: success toast — dialog closes
    US->>QR: refreshQuoteIfIsinChanged(deps, {previousIsin, nextIsin, stockId, page})
    opt cISIN changed
        QR->>QR: refreshStockQuote → refreshOnlineData(stocksPage, {stockIds: [cID]})
    end
```

## Related documents

- [Add Stock](add-stock.md) · [Delete Stock](delete-stock.md)
- [`/src/app/usecases/README.md`](/src/app/usecases/README.md) §5.2
- `/tests/e2e/dialog-actions.spec.ts` — `updateStock: edits the stock's URL via the row menu`
