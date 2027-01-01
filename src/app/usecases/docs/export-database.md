# Export Database — File-by-File Walkthrough

This document traces what happens, file by file, when a user exports the database to a
JSON backup, on request encrypted with a password. Unlike every CRUD flow documented so far,
there is no id to guard — the dialog's entire job is to read the whole database consistently, check it for
problems the *import* side would reject, and hand the result to the browser's download
mechanism.

## Quick file map

| Layer               | File                                                                                                           | Role                                                                                                     |
|---------------------|----------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------|
| Entry point         | `/src/adapters/ui/views/HeaderBar.vue` (Home view)                                                             | Renders the **Export Database** toolbar button                                                           |
| Action wiring       | `/src/adapters/ui/composables/useHeaderBarActions.ts`                                                          | Guards on `records.accounts.items.length` — deliberately the length, not `hasActiveAccount` (see step 1) |
| Dialog registration | `/src/adapters/ui/plugins/components.ts`                                                                       | Maps `"exportDatabase"` to `ExportDatabase.vue`                                                          |
| Dialog component    | `/src/adapters/ui/components/dialogs/ExportDatabase.vue`                                                       | Text preview, the encryption checkbox and two password fields; the rest lives in the controller          |
| Dialog controller   | `/src/adapters/ui/composables/useExportDialog.ts` (`useExportDatabaseDialogController`)                        | Builds the filename, wires the usecase's confirmation callbacks to `alertAdapter`                        |
| Usecase             | `/src/app/usecases/backup/export.ts` (`exportDatabaseUsecase`)                                                 | Reads the whole DB in one transaction, checks consistency, serializes, verifies, writes                  |
| Consistency checks  | `/src/app/usecases/backup/exportHelpers.ts` (`findExportConsistencyIssues`, `hasExportConsistencyIssues`); oversells via `findOversoldStocks` in `/src/domain/logic.ts` | Wraps the shared `findReferentialIssues` — the same check the *import* side runs                         |
| Filename/metadata   | `/src/app/usecases/backup/exportHelpers.ts` (`createExportFilename`, `createExportMetadata`, `estimateSizeKb`) | `{isoDate}_{dbVersion}_{dbName}.json`, the `sm` metadata block, UTF-8 byte-length estimation             |
| Database snapshot   | `/src/adapters/driven/database/...` (`databaseAdapter.getAllRecords`)                                          | One transaction reading all four stores at a single point in time                                        |
| Serialization       | `/src/adapters/driven/...` (`importExportAdapter.stringifyDatabase`, `verifyExportIntegrity`)                  | Builds the JSON string and re-parses it as a sanity check before writing                                 |
| Encryption          | `/src/adapters/driven/backupCrypto.ts` (`encryptBackupText`), format in `/src/domain/importExport/encryptedBackup.ts` | PBKDF2 + AES-GCM via WebCrypto; only with a password                                              |
| File write          | `/src/adapters/driven/...` (`browserAdapter.writeBufferToFile`)                                                | Triggers the actual `browser.downloads.download`                                                         |

## Step by step

### 1. Opening the dialog — a length check, deliberately not `hasActiveAccount`

`HeaderBar.vue`'s **Export Database** dispatches to `useHeaderBarActions.ts`'s
`exportDatabase`:

```ts
exportDatabase: async () => {
    if (records.accounts.items.length === 0) {
        await alertAdapter.feedbackInfo(t("views.headerBar.infoTitle"), t("views.headerBar.messages.noAccount"));
    } else {
        openDialog("exportDatabase");
    }
},
```

This is the one header-bar action that keeps the plain length test rather than adopting
`hasActiveAccount` the way `updateAccount`/`deleteAccountConfirmation`/`addBookingType`
did. The comment in the file is explicit about why: export writes the **whole**
database, every account, not the active one — so "does any account exist" really is its
precondition, unlike an action that operates *on* the currently active account.

### 2. The dialog — a preview and an optional password

`ExportDatabase.vue` has no injected form manager. It shows a disabled
`v-textarea` showing `dialogText` — a reactive preview string (`computed`, `t("...text", {filename})`)
using a filename resolved from today's date, and the checkbox "Encrypt with a password",
which is off by default. Switched on, it shows a warning that a lost password cannot be
recovered, and two password fields: at least `MIN_BACKUP_PASSWORD_LENGTH` (12) characters,
and both the same. The fields are in a `BaseDialogForm`, whose `formRef` goes to
`submitGuard`, so an invalid password stops the export before `run()`.

### 3. Clicking OK — the controller re-derives the filename

```ts
async function run(): Promise<void> {
    const exportFilename = buildFilename();   // re-derived HERE, not reused from dialogText
    await exportDatabaseUsecase({...}, {filename: exportFilename, password, notifyEstimatedSize, confirmLargeFile});
}
```

The filename shown in the dialog's preview text and the filename actually written are
resolved from `new Date()` independently on purpose — `run()` never reuses the preview's
value. The preview itself refreshes on a coarse (once-a-minute) timer for as long as the
dialog stays mounted, rather than freezing at the moment the dialog opened: an earlier
version captured it once, so a dialog left open across midnight kept showing yesterday's
filename right up until the moment `run()` silently wrote today's — accurate on disk, stale
on screen. The timer keeps what's displayed matching what a click on OK would produce
right now.

### 4. The usecase — `exportDatabaseUsecase`

`/src/app/usecases/backup/export.ts`'s `exportDatabaseUsecase`, in order:

1. **One transactional read**: `databaseAdapter.getAllRecords()` — not four independent
   `repository.findAll()` calls. Each of those would open its **own** transaction, so the
   four stores would be read at four different points in time, immediately before
   checking referential integrity *across* them. A write landing between two of the reads
   would produce a consistency survey of a state the database was never actually in — on
   the one path whose entire output must later be re-importable.
2. **Consistency check**: `findExportConsistencyIssues` runs the same
   `findReferentialIssues` the import path's `validateForeignKeys` runs — so export now
   blocks on exactly what import would reject. This used to check only
   `cAccountNumberID` on the three child collections; a stock deleted while bookings
   still referenced it (a state `removeStockUsecase`'s `canDelete` guard normally
   prevents — see [Delete Stock](delete-stock.md) — but which pre-existing data could
   still carry) left a dangling `cStockID` that this check now also catches.
3. **Two distinct refusals, not one**: an empty database (`issues.noAccounts`) throws
   `EXPORT_DATABASE.EMPTY` under `ERROR_CATEGORY.VALIDATION`; an *inconsistent* one
   throws `EXPORT_DATABASE.A` under `ERROR_CATEGORY.DATABASE`. These used to share one
   error code, which told a user exporting immediately after a fresh install that their (nonexistent) data had "failed
   validation" — the refusal was right, the diagnosis
   was not. `EXPORT_DATABASE.A` (and `B` below) appends the affected records to its message,
   each with its date, company or name (`describeExportProblems`, at most ten).
4. **Oversell check**: `findOversoldStocks` replays each stock's buys and sells with its
   own account's booking types (`findOversoldSaleIds`, the same check the booking
   add/update/delete usecases run). If any sale sells more shares than are held at its
   date, the export throws `xx_export_oversold` under `ERROR_CATEGORY.VALIDATION` before
   anything is serialized or written. The affected companies are appended to the
   message so the user knows which bookings to correct. The booking usecases already
   refuse to create an oversell, so this catches data from before those guards or from
   an imported backup.
5. **Serialize and self-verify**: `importExportAdapter.stringifyDatabase(...)` builds the
   JSON string from the records and the settings (`pickBackupSettings`, see below), then `verifyExportIntegrity(dataString)` re-parses that *exact* string as
   a sanity check before anything is written — not a parse of some other representation
   of the same data. It runs `validateBackup` and `validateDataIntegrity` (IDs, references,
   booking-type roles, amounts) on it and throws `EXPORT_DATABASE.B` on any error, so every
   file the export writes passes them. That is why [Import Database](import-database.md) no
   longer runs `validateDataIntegrity` itself.
6. **Encrypt**, only if `input.password` is not `undefined`:
   `importExportAdapter.encryptBackup(dataString, password)`. It decrypts its own result and
   compares it with the verified JSON before returning it, so the file is known to be
   readable. A password that is too short throws instead of writing a plain file.
7. **Size gate, in two tiers**, on the text that is written — encryption makes it a third
   larger:
    - Above `MAX_EXPORT_SIZE_KB` (`INDEXED_DB.MAX_FILE_SIZE / 1024`, i.e. 64 MB) the export
      is refused outright (`EXPORT_DATABASE.TOO_LARGE`). This cap is deliberately the **same** number the import side
      enforces (`useImportDialog.validateFile` and
      `IMPORT_EXPORT_SERVICE.F`) — the two ends of the backup round trip used to check
      different sizes, so a database whose serialized form exceeded 64 MB could still be
      exported (it only warned around 10 MB) and then could never be restored from that
      exact backup.
    - Above `LARGE_FILE_THRESHOLD_KB` (10 MB) but under the hard cap,
      `input.confirmLargeFile(estimatedSize)` asks the user to proceed; below it,
      `input.notifyEstimatedSize` just informs them of the size. Declining the large-file
      confirmation returns `{cancelled: true}` without writing anything.
8. **Write**: `browserAdapter.writeBufferToFile(exportData, filename)` triggers the
   browser's download mechanism, then `runtime.resetTeleport()` closes the dialog. With
   Firefox set to "Always ask where to save files", the download opens a "Save as" dialog;
   canceling it makes `downloads.download()` reject with "Download canceled by the user",
   which `writeBufferToFile` turns into a `false` result (blob URL released), so the usecase
   returns `{cancelled: true}` — the user's decision, not an export error.
   `writeBufferToFile` resolves only when `downloads.onChanged` reports the download as
   `complete`, not when it starts. An `interrupted` download (disk full, folder not
   writable) throws `USE_BROWSER.J`, so a file that was never written is not recorded as a
   backup (§6). A cancel from the downloads panel (`USER_CANCELED`), and a download still
   unfinished after 10 minutes, give `false` like a canceled "Save as" dialog.
   Firefox for Android does not support the downloads API. There a link starts the download
   and the result is `"unconfirmed"`; `input.confirmWritten` then asks the user whether the
   file was saved, and "No" counts as canceled.

The `settings` part of the file holds the theme, the default currency, the quote service, the page
sizes and the lists of exchange rates, indexes, materials and stock exchanges, under their storage
keys. `pickBackupSettings` (`domain/importExport/backupSettings.ts`) leaves out what describes one
browser profile: the active account, the last export time, the cached exchange rates and the debug
switch. The part is optional, so `cDBVersion` did not change: older backups stay importable, and an
older build ignores it.

#### The encrypted file

Still a `.json` file, with the same backup JSON inside:

```json
{"format": "kontenmanager-encrypted-backup", "version": 1, "iterations": 600000, "salt": "…", "iv": "…", "data": "…"}
```

The key is derived from the password with PBKDF2-SHA-256 and a random salt; the data is
encrypted with AES-256-GCM, which also detects any change to the data or the header. The
password is not stored anywhere, so without it the file cannot be restored. Builds without this
feature reject the file as an invalid backup, because it has no `sm.cDBVersion`.

### 5. Confirmation callbacks — the same busy-dialog handling as everywhere else

Both `notifyEstimatedSize` and `confirmLargeFile` are supplied by
`useExportDialog.ts`, wired to `alertAdapter.feedbackInfo`/`feedbackConfirm`.
`confirmLargeFile` absorbs the same specific rejection documented in
[Delete Booking](delete-booking.md) §2 and [Delete Stock](delete-stock.md) §3 — a
`feedbackConfirm` call rejecting because another confirmation is already open is read as
"not confirmed" rather than propagated as an export failure; any other rejection (the
alert sink being unavailable at all) still propagates.

### 6. Recording the export — feeds the backup reminder

After the usecase returns, `run()` calls the dialog's `recordExport` callback
(`ExportDatabase.vue`: `settings.setLastExport(Date.now())`) unless the result is
`{cancelled: true}`. That date is what `AppIndex.vue`'s start-up backup reminder
(`isBackupReminderDue`) compares against. A failure here is only logged, not reported:
the backup itself already succeeded.

## Sequence diagram

```mermaid
sequenceDiagram
    actor U as User
    participant HB as HeaderBar.vue
    participant DP as DialogPort.vue
    participant ED as ExportDatabase.vue
    participant EC as useExportDialog.ts
    participant DG as submitGuard
    participant UC as exportDatabaseUsecase
    participant DB as databaseAdapter
    participant IE as importExportAdapter
    participant FS as browserAdapter

    U->>HB: click "Export Database"
    HB->>HB: records.accounts.items.length === 0 ?
    HB->>DP: setTeleport(exportDatabase)
    DP->>ED: mount <exportDatabase>
    ED->>EC: dialogText (preview filename)
    opt encrypt with a password
        U->>ED: tick the checkbox, enter the password twice
    end
    U->>DP: click OK
    DP->>ED: onClickOk()
    ED->>DG: submitGuard({formRef, operation})
    DG->>DG: formRef.validate() (password rules)
    DG->>ED: operation()
    ED->>EC: run()
    EC->>UC: exportDatabaseUsecase({filename, settings, password?, callbacks...})
    UC->>DB: getAllRecords() — one transaction
    UC->>UC: findExportConsistencyIssues(...) + findOversoldStocks(...)
    alt inconsistent, empty, or oversold
        UC-->>ED: throws
    else consistent
        UC->>IE: stringifyDatabase(...) + verifyExportIntegrity(...)
        opt password given
            UC->>IE: encryptBackup(json, password)
        end
        UC->>UC: estimateSizeKb(...)
        opt above MAX_EXPORT_SIZE_KB
            UC-->>ED: throws, nothing written
        end
        alt above LARGE_FILE_THRESHOLD_KB
            UC->>EC: confirmLargeFile(size)
            EC->>U: confirmation prompt (declined → canceled, nothing written)
        else
            UC->>EC: notifyEstimatedSize(size)
        end
        UC->>FS: writeBufferToFile(exportData, filename)
        FS-->>UC: true, false (download canceled) or "unconfirmed" (Android)
        opt "unconfirmed"
            UC->>EC: confirmWritten(filename)
            EC->>U: "Was the file saved?" prompt
        end
        UC->>UC: resetTeleport()
        UC-->>EC: {estimatedSizeKb, cancelled: !written}
        opt not cancelled
            EC->>ED: recordExport() → settings.setLastExport(now) (failure only logged)
        end
        ED->>U: dialog closes / browser download prompt
    end
```

## Related documents

- [Import Database](import-database.md) — the round trip this flow's own consistency
  check and size cap are calibrated against
- [`/src/app/usecases/README.md`](/src/app/usecases/README.md) §8
- `/tests/e2e/dialog-actions.spec.ts` — `exportDatabase: triggers a download with the current data`
- `/tests/e2e/dialog-actions.spec.ts` — `encryptedBackup: an export with a password is imported only with that password`
