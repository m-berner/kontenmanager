# Show Win/Loss — File-by-File Walkthrough

This document traces what happens when a user opens the gain/loss overview for a stock from
its row menu on the Company view. It is the sibling of [Show Dividend](show-dividend.md) and
follows the same read-only dialog mechanism; its only non-trivial part is the FIFO lot
matching that attributes a purchase cost to each sale.

## Quick file map

| Layer                | File                                                          | Role                                                                                        |
|----------------------|---------------------------------------------------------------|---------------------------------------------------------------------------------------------|
| Entry point          | `/src/adapters/ui/components/DotMenu.vue` (row action menu)   | Renders the **Gain/loss overview** row action (`createCompanyMenuItems`, id `show-win-loss`) |
| Action wiring        | `/src/adapters/ui/composables/useMenu.ts` (`useMenuAction`)   | Dispatches `showWinLoss`, opens the dialog with `runtime.activeId` set to the clicked row   |
| Dialog registration  | `/src/adapters/ui/plugins/components.ts`                      | Maps `"showWinLoss"` to `ShowWinLoss.vue`, opened with `dialogOk: false`                    |
| Dialog component     | `/src/adapters/ui/components/dialogs/ShowWinLoss.vue`         | Paginated table of one stock's sales plus a total row; no form, no `onClickOk`              |
| Aggregation (store)  | `/src/adapters/ui/stores/bookings.ts` (`winLossByStockId`)    | Thin wrapper over the domain function                                                       |
| Aggregation (domain) | `/src/domain/logic.ts` (`getRealizedWinLossByStockId`)        | Resolves Buy/Sell types by role and matches each sale against the oldest buy lots           |

## Step by step

### 1. Opening the dialog

Identical to [Show Dividend](show-dividend.md) §1: `useMenu.ts`'s `executeAction` sets
`runtime.activeId = recordId`, then

```ts
async showWinLoss() {
    openDialog("showWinLoss", false);
},
```

`dialogOk: false` makes `DialogPort.vue` omit the OK button — only close applies.

### 2. Computing the rows

`getRealizedWinLossByStockId(bookings, stockId, bookingTypes)`:

1. Resolves the account's `buy` and `sell` types by `cRole` (never by name or a fixed id).
2. Takes the stock's BUY and SELL bookings and sorts them oldest-first by `cBookDate`
   (`compareIsoDateDesc`, so an undated legacy row sorts as oldest instead of poisoning the
   sort with `NaN`). On the same date, buys come before sells, then by `cID`.
3. Each BUY becomes a lot `{count, costPerShare = cDebit / cCount}`.
4. Each SELL consumes the oldest lots first. Its price gain is `cCredit` minus the consumed
   shares' cost. If the lots run out before the sold count is covered, the row's `winLoss`
   is `null` — the dialog shows "Purchase cost unknown" rather than treating the missing cost
   as zero (which would report the entire sale as profit).
5. Rows are returned newest sale first.

Attributing the *oldest* lots to sales is the same assumption `calculateInvestByStockId`
makes when it attributes the *newest* lots to the shares still held, so the realized figures
here and the invested amount on the Company table agree.

### 3. What is not included

Fees, taxes, soli, source tax and transaction tax are stored in their own booking fields,
not in `cDebit`/`cCredit`, and are not part of this figure — it is a price gain, matching the
"Kurs-Gewinn"/"Price gain" column of the stock table. The total row sums only sales with a
known cost.

### 4. Pagination

Page size is persisted separately from the dividend dialog's, as `sWinLossPerPage`
(`BROWSER_STORAGE.WIN_LOSS_PER_PAGE`, default 9) via `settings.setWinLossPerPage`.

## Sequence diagram

```mermaid
sequenceDiagram
    actor U as User
    participant DM as DotMenu.vue
    participant UM as useMenu.ts
    participant RT as runtime store
    participant DP as DialogPort.vue
    participant SW as ShowWinLoss.vue
    participant BookSt as bookings store
    participant Logic as domain/logic.ts

    U->>DM: click row → Gain/loss overview
    DM->>UM: executeAction("showWinLoss", recordId)
    UM->>RT: activeId = recordId
    UM->>RT: setTeleport(showWinLoss, dialogOk=false)
    RT-->>DP: dialogName/dialogVisibility change
    DP->>SW: mount <showWinLoss> — no OK button rendered
    SW->>BookSt: winLossByStockId(activeId, bookingTypes.items)
    BookSt->>Logic: getRealizedWinLossByStockId(bookings, stockId, bookingTypes)
    Logic->>Logic: resolveTypeIdByRole(bookingTypes, BUY / SELL)
    Logic->>Logic: sort BUY/SELL oldest-first (same day: buys first, then cID)
    loop each booking in order
        alt BUY
            Logic->>Logic: push lot {count, costPerShare = cDebit / cCount}
        else SELL
            Logic->>Logic: consume oldest lots, cost += used × costPerShare
            alt sold count covered by lots
                Logic->>Logic: winLoss = round2(cCredit − cost)
            else lots ran out
                Logic->>Logic: winLoss = null
            end
        end
    end
    Logic-->>SW: [{id, bookDate, count, proceeds, winLoss}, ...] newest first
    SW->>SW: total = Σ winLoss (null rows skipped)
    SW->>U: paginated table + total row ("Purchase cost unknown" for null)
```

## Related documents

- [Show Dividend](show-dividend.md) — the sibling read-only row-menu dialog this one mirrors
- [Edit Stock](edit-stock.md) — the same row-menu / `runtime.activeId` entry pattern
- [`/src/app/usecases/README.md`](/src/app/usecases/README.md) §7.4
- `/tests/unit/domain/logic.test.ts` — `getRealizedWinLossByStockId` (FIFO, ordering, day trade, uncovered sale)
- `/tests/e2e/dialog-actions.spec.ts` — `showWinLoss: opens the read-only win/loss dialog for a stock, then closes`
  (the fixture has no sell booking, so this exercises the empty-state path)
