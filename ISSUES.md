# ISSUES — weaknesses of the app, 2026-12-20 (round 2)

## Scope & method

- An inline read of `src/` on branch `dev-809` at `fa29157`, with no subagents. The previous
  register (W1–W38, L1) was closed and emptied in `c305fc7`. None of its items is repeated here.
- **Focus:** the code that changed since the last full audit (`ee1e742`, 2026-12-19), roughly
  35 commits:
  - undo after a delete (W4);
  - backup reminder (W1);
  - per-host request cap (W23);
  - ECB / last-good FX fallback (W8);
  - finanzen.net and Aktien-Check removed;
  - data migrations dropped, and the too-old database handling;
  - import integrity checks removed;
  - the TitleBar, DynamicList, Ctrl+Alt+R and recordToForm extractions.
- **Tags:**
  - **Verified:** the behavior was traced through the code end to end.
  - **Reasoned:** it depends on runtime conditions that were not reproduced, such as host
    latency.
- All three findings were fixed in the same session. See *Fix status* below.

## Summary

| #  | Severity | Tag      | Area        | Weakness                                                                                   | Status |
|----|----------|----------|-------------|--------------------------------------------------------------------------------------------|--------|
| N1 | Low      | Verified | data safety | An export counts as a backup as soon as the download *starts*; a failed download silences the backup reminder for 30 days | Fixed |
| N2 | Low      | Reasoned | market data | Time spent waiting for a per-host slot counts against the request's 30 s timeout            | Fixed |
| N3 | Info     | Verified | market data | Ctrl+Alt+R also deletes the remembered FX rates (the last stage of the W8 fallback)        | Fixed |

## Findings

### N1 — A failed export download still counts as a backup (Low, Verified)

- **Where:**
  - `src/adapters/driven/browserAdapter.ts:510`
  - `src/app/usecases/backup/export.ts:161`
  - `src/adapters/ui/composables/useExportDialog.ts:126`
- **What:** `browser.downloads.download()` resolves once the download has been *started*. The
  adapter returns `true` at that point. `exportDatabaseUsecase` turns that into
  `cancelled: false`, and `useExportDialog` then calls `recordExport()`, which writes
  `sLastExport = now`. The adapter does register an `onChanged` listener, but only to release the
  blob URL. An `interrupted` end state (disk full, target folder not writable, file locked,
  antivirus) never reaches the caller.
- **Failure scenario:**
  1. The download folder is on a full or removed drive.
  2. The user exports, and Firefox shows the download as failed.
  3. The app has already recorded the export.
  4. At the next start, `isBackupReminderDue` returns false, so no reminder appears for 30 days.
     That is exactly the case the reminder (W1) exists for.
  5. No "export failed" alert appears either.
- **Fix direction:**
  - Resolve `true` only when `onChanged` reports `complete` for this download id.
  - Report `interrupted` as an export error.
  - The listener and its id bookkeeping are already in place. Only the promise has to wait for
    them, and the existing lifetime backstop bounds the wait.

### N2 — Slot waiting eats into the per-request timeout (Low, Reasoned)

- **Where:**
  - `src/adapters/driven/fetch/httpClient.ts:138` (timer started)
  - `src/adapters/driven/fetch/httpClient.ts:161` (slot acquired)
  - `src/adapters/driven/fetchAdapter.ts:586` (one request per stock, all at once)
- **What:**
  - `fetchAndRead` starts its 30 s budget timer before `acquireHostSlot`. The time a request
    spends queued behind the `MAX_CONCURRENT_PER_HOST = 4` cap therefore counts as its own
    request time.
  - `fetchMinRateMaxData` starts all requests of a page at once, one per stock. The page size
    goes up to 13.
  - The visible page's load and a running holding-sweep page can hit the same quote host at the
    same time.
- **Failure scenario:**
  1. On a slow quote host taking about 8 s per page, a 13-stock page runs in 4 waves.
  2. The fourth wave starts after about 24 s and has about 6 s left.
  3. Those stocks hit the timeout and are listed as failed quotes, although the host answered
     every request it actually received.
  4. Retries make it worse: the 1 s / 2 s backoff runs inside the same budget.
- **Fix direction:**
  - Start the timeout after the slot is granted, or give the wait its own budget.
  - Caller aborts (page change) already cancel a waiting request, so this does not reintroduce
    unbounded waits.

### N3 — The settings reset also drops the remembered FX rates (Info, Verified)

- **Where:** `src/adapters/ui/composables/useResetStorage.ts:109-110`
- **What:** Ctrl+Alt+R calls `browser.storage.local.clear()` and re-seeds the defaults. It
  carries over only `sLastExport`, with the reasoning that it "records a fact about the data,
  not a preference". `LAST_FX_RATES` (the last-good rates that are the third stage of the W8
  fallback) is the same kind of fact, but it is wiped.
- **Effect:**
  - The running tab keeps its in-memory copy (`appAdapter`'s `lastFxRates`).
  - After the next restart, a day on which both fx-rate.net and the ECB fail shows quotes
    unconverted instead of with a rate up to 7 days old.
  - Small, but it contradicts the rule the same function states for `sLastExport`.
- **Fix direction:** Carry `LAST_FX_RATES` over the reset the same way as `sLastExport`.

## Fix status (2026-12-20)

| #  | Fix | Tests |
|----|-----|-------|
| N1 | `writeBufferToFile` resolves only when `downloads.onChanged` reports its own download as `complete`; a completion seen before the id is known still counts. `interrupted` throws `USE_BROWSER.J` with the browser's reason, so the export shows an error and no export date is recorded. A cancel from the downloads panel (`USER_CANCELED`) returns `false` like a canceled "Save as" dialog. A download still unfinished after 10 minutes also returns `false`, so it is not recorded. | browserAdapter tests: complete, still in progress, completion before the id, interrupted, panel cancel, never finished |
| N2 | `fetchAndRead` starts its 30 s timer when the first host slot is granted. The wait stays bounded: each request ahead holds its slot for at most its own budget, and a caller abort still cancels a waiting request. | httpClient test: a request queued 25 s is still running 10 s after it got its slot (fails without the fix) |
| N3 | Ctrl+Alt+R reads `sLastFxRates` before clearing storage and writes it back after re-seeding, the same way as `sLastExport`. | useResetStorage tests: rates kept; nothing written when none were remembered |

## Checked and found correct

These looked risky and were traced to correct behavior:

- **Undo of a booking or stock delete:**
  - The deps are built when Undo is clicked, so the restored row joins the store only when its
    account is the one shown.
  - The oversell check reads the repository, not the active-account store.
  - A gone booking type or stock, or a taken id, ISIN or IBAN, is reported as
    `xx_undo_conflict`.
  - `take()` clears the offer before running it, so a double click restores once.
  - An import withdraws a pending offer (`onBeforeWrite`).
- **Undo of an account delete:**
  - The snapshot is filtered to the deleted account.
  - The restore is a single `add`-only transaction, so a taken id fails instead of overwriting.
- **ECB fallback:**
  - The pair math (`perEur[YYY] / perEur[XXX]`) matches fx-rate.net's "units of YYY per XXX".
  - An abort is checked after both awaits.
  - A fallback still leaves `baseRatesOk = false`, so the degraded banner appears with its
    source and date.
  - Only fx-rate.net's own results are remembered as last-good rates, never ECB rates.
- **Per-host cap:** A slot is released in `finally`, passed straight to the next waiter, and an
  aborted waiter removes itself from the queue without taking a slot.
- **Retired settings:** `installStorageLocal` resets a stored provider no longer in
  `FETCH.PROVIDERS`. `none` is a provider key, so "Disabled" survives an update.
- **Ctrl+Alt+R:** The active account is re-adopted and the records re-initialized. The export
  date survives.
- **Grouping bookings by stock (W12):** Groups keep `items` order, so the FIFO results are
  unchanged.
