# src/ audit — 2026-12-18 (second pass)

## Scope & method
- Direct reading, no subagents. Scoped to code that changed since the last full-tree audit
  (2026-09-24): the per-company win/loss overview (`abc0d47`) and the booking-overview company
  column (`e3094e2`, `0f98314`), plus same-day fix `0a0a802`.
- Files read: `src/domain/logic.ts` (FIFO/realized win/loss, `initializeRecords`),
  `components/dialogs/ShowWinLoss.vue`, `composables/bookingSearch.ts`, `stores/bookings.ts`,
  the win/loss diffs to `stores/settings.ts`, `useMenu.ts`, `useHeaderBarActions.ts`,
  `plugins/components.ts`, `constants/ui/{headers,menus,translationKeys}.ts`, `types/uiLayer/*`.
- Locale files: `npm run lint:i18n` passes; de/en key sets identical (`gui.json` 324/324,
  `messages.json` 16/16); 0 placeholder-token mismatches.

## Findings
None. The full local gate is green: `test:unit` 985/985, `test:typescript`, `lint`, `lint:i18n`.

## Checked and confirmed correct
- `getRealizedWinLossByStockId` and `calculateInvestByStockId` use the same lot matching: undated
  rows sort as the oldest in both, and same-day ties go by `cID` in both (since `0a0a802`). So the
  shares still held and the shares sold agree.
- `ShowWinLoss` total leaves out `null` rows on purpose (documented in the component).
- `sWinLossPerPage` is wired through `syncFromStorage`, `applyStorageChange` and its setter,
  matching `sDividendsPerPage`.
- Company column: the `cStockID` 0 placeholder has `cCompany ""` and renders blank. The search
  filter treats `""` as no match. The column is unsortable on purpose (sorting by the key would
  order by id).
- `COMPONENTS.DIALOGS.SHOW_DIVIDEND`, `UPDATE_QUOTE`, `DELETE_ACCOUNT_CONFIRMATION` and
  `OPEN_LINK` had no consumer (dialog names are typed in `types/uiLayer/dialogs.ts` and passed
  as literals); removed.

## Known gaps (deliberately not fixed)
- **Oversold stock: win/loss and invested amount disagree.** `getRealizedWinLossByStockId` and
  `calculateInvestByStockId` in `src/domain/logic.ts`.
  - Failure scenario: BUY 10 on day 1 (1,000), SELL 15 on day 2, BUY 10 on day 3 (1,200).
  - The holding is 5 shares. `calculateInvestByStockId` assigns them to the newest lot, so the
    invested amount is 600.
  - The win/loss walk uses up the day-1 lot on the sale and has 5 shares left over with no cost
    basis, so the sale shows "cost unknown". It then keeps all 10 day-3 shares as still held.
  - So the two views account for a different number of held shares.
  - The two figures are still not reconciled: the input is invalid (more shares sold than bought
    before the sale), and the dialog marks the row as "cost unknown" instead of reporting a
    made-up gain.
  - **Now prevented at save and delete time:** `addBookingUsecase` and `updateBookingUsecase`
    refuse a write that creates a new oversold sale (`xx_oversold_sale`), and
    `removeBookingUsecase` refuses such a delete (`xx_oversold_delete`), all via
    `findOversoldSaleIds` in `src/domain/logic.ts`. Sales that were already oversold do not block
    a change, so they can be repaired.
  - **Export refuses oversold data:** `exportDatabaseUsecase` cancels with `xx_export_oversold`
    and names the affected companies (`findOversoldStocks` in
    `src/domain/logic.ts`), so a backup never carries an oversell.
  - **Import refuses oversold data:** `importDatabaseUsecase` reports the affected companies via
    `onOversoldStocks` and returns before either confirmation or any write. With this, every
    path into and out of the database is guarded (`findOversoldStocks` /
    `findOversoldSaleIds` in `src/domain/logic.ts`). The 2026-12-18 backup
    (`2026-12-18_30_kontenmanager.db.json`) was checked and contains no oversells.

## Coverage gaps / caveats
- Only the files changed since 2026-09-24 were read. The rest of the tree was last fully read on
  2026-09-09/09-24, and an earlier audit today found the one Medium fixed in `0a0a802`.
- `test:e2e` was not run (no fixes, no flow changes).
