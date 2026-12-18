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
- When a SELL exceeds the earlier BUYs (oversold, invalid data), win/loss shows "cost unknown"
  (`null`). The invested amount still attributes the newest lots to the position. The two figures
  can disagree here, but the input is invalid and the dialog labels the row, so this was not fixed.
- `ShowWinLoss` total leaves out `null` rows on purpose (documented in the component).
- `sWinLossPerPage` is wired through `syncFromStorage`, `applyStorageChange` and its setter,
  matching `sDividendsPerPage`.
- Company column: the `cStockID` 0 placeholder has `cCompany ""` and renders blank. The search
  filter treats `""` as no match. The column is unsortable on purpose (sorting by the key would
  order by id).
- `COMPONENTS.DIALOGS.SHOW_DIVIDEND` constant has no consumer (pre-existing, cosmetic; not flagged).

## Coverage gaps / caveats
- Only the files changed since 2026-09-24 were read. The rest of the tree was last fully read on
  2026-09-09/09-24, and an earlier audit today found the one Medium fixed in `0a0a802`.
- `test:e2e` was not run (no fixes, no flow changes).
