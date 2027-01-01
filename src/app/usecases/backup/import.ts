/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {setActiveAccountIdPersisted} from "@/app/usecases/portAdapters";
import type {ImportExportPort, RecordsPort, RuntimePort, SettingsPort} from "@/app/usecases/ports";

import {BROWSER_STORAGE, INDEXED_DB} from "@/domain/constants";
import {ERROR_DEFINITIONS, isAppError} from "@/domain/errors";
import {pickBackupSettings} from "@/domain/importExport/backupSettings";
import {isEncryptedBackup} from "@/domain/importExport/encryptedBackup";
import {findOversoldStocks} from "@/domain/logic";
import type {BackupSettings, BatchOperationDescriptor, StorageValueType} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {buildModernImportPlan, getImportCounts, type ImportCounts, normalizeModernBackup} from "./importHelpers";

const SM_RESTORE_ACCOUNT_ID = 1;

export type ImportDatabaseUsecaseDeps = {
    importExportAdapter: ImportExportPort;
    atomicImport: (stores: BatchOperationDescriptor[]) => Promise<void>;
    records: RecordsPort;
    settings: SettingsPort;
    runtime: RuntimePort;
    setStorage: (key: string, value: StorageValueType) => Promise<void>;
    /** Applies and persists settings; reports its own failures. */
    applySettings: (settings: BackupSettings) => Promise<void>;
    clearStocksPages?: () => void;
    clearHttpCache?: () => void;
};

export async function importDatabaseUsecase(
    deps: ImportDatabaseUsecaseDeps,
    input: {
        fileBlob: Blob;
        /** For a password-protected backup; ignored for a plain one. */
        password?: string;
        initMessages: { title: string; message: string };
        onResetFileInput: () => void;
        onInvalidBackup: () => Promise<void>;
        /**
         * The backup is password-protected and could not be opened. Nothing
         * was written, and the file stays selected for another try.
         *
         * @param _reason - `"wrong"` also covers a damaged file: the two
         *   cannot be told apart.
         */
        onPasswordRejected: (_reason: "missing" | "wrong") => Promise<void>;
        /**
         * The backup holds an oversold sale (more shares sold than held at its
         * date). The import is refused before any confirmation or write.
         *
         * @param _companies - The affected stocks' company names (`#cID` when blank).
         */
        onOversoldStocks: (_companies: string[]) => Promise<void>;
        confirmUndatedBookings: (_counts: ImportCounts) => Promise<boolean>;
        confirmProceed: (_counts: ImportCounts, _existingCounts: ImportCounts) => Promise<boolean>;
        /**
         * Take the pre-import snapshot. Called once, immediately before the
         * first write and after both confirmations — so a file that fails to
         * parse, fails validation, or is declined never triggers a
         * whole-database read.
         *
         * @returns `false` when no snapshot could be taken, which aborts the
         *   import: writing without a way back is worse than not importing.
         */
        prepareRollback: () => Promise<boolean>;
        onImported: (_counts: ImportCounts) => Promise<void>;
        /**
         * @param _message - The failure to report.
         * @param _didAttemptWrite - Whether `atomicImport` was reached. `false`
         *   means the database is untouched and a rollback would clear and
         *   rewrite every store to undo nothing — see the flag's declaration.
         */
        onError: (_message: string, _didAttemptWrite: boolean) => Promise<void>;
    }
): Promise<void> {
    const originalActiveId = deps.settings.activeAccountId;
    /**
     * Whether the import got as far as writing to IndexedDB.
     *
     * Set immediately *before* `atomicImport` rather than after, deliberately:
     * `transactionManager.execute` logs "failed after its writes were
     * committed" for the case where the transaction auto-committed before the
     * error was thrown, so a throw out of `atomicImport` is not proof that
     * nothing landed. Erring toward "we wrote" costs a redundant restore; the
     * other direction loses data.
     */
    let didAttemptWrite = false;

    try {
        let backup = await deps.importExportAdapter.readJsonFile(input.fileBlob);

        if (isEncryptedBackup(backup)) {
            if (!input.password) {
                await input.onPasswordRejected("missing");
                return;
            }
            const decrypted = await deps.importExportAdapter.decryptBackup(backup, input.password);
            if (!decrypted) {
                await input.onPasswordRejected("wrong");
                return;
            }
            backup = decrypted;
        }

        const validation = deps.importExportAdapter.validateBackup(backup);

        if (!validation.isValid) {
            await input.onInvalidBackup();
            return;
        }

        // No data-integrity check here. Every backup comes from this app's export, which runs
        // `validateDataIntegrity` on the file it is about to write (`verifyExportIntegrity`) and
        // refuses to write one that fails it. Identifiers are stored already normalized, so the unique
        // indexes cannot collide either.
        //
        // Oversold sales are the exception, because older builds of schema 30 could still export them.
        // Refused, not confirmed: an oversold sale has no cost basis, so the win/loss dialog and the
        // invested amount would disagree, and the next export would refuse the data anyway. Checked on
        // the normalized data the import would write, and before both confirmations, so the user is
        // never asked to wipe their database for a file that is then rejected.
        const normalized = normalizeModernBackup(backup);

        const oversold = findOversoldStocks(normalized);
        if (oversold.length > 0) {
            await input.onOversoldStocks(oversold.map((s) => s.cCompany || `#${s.cID}`));
            deps.runtime.resetTeleport();
            return;
        }

        const counts = getImportCounts(backup);

        // Asked BEFORE the destructive confirmation below, so a user who does not want undated
        // bookings can decline without first having agreed to wipe the existing database.
        //
        // Undated bookings are not rejected outright, because dropping them would silently lose real
        // amounts, and `normalizeDate` deliberately refuses to invent a date. But they cannot be
        // imported silently either: an undated booking is counted by the all-time totals and by no
        // calendar year, so the accounting dialog's "Total" would disagree with the sum of its
        // per-year rows. Both booking usecases reject a blank date, so this is the only way one can
        // enter the database.
        if (counts.undatedBookings > 0) {
            const shouldImportUndated = await input.confirmUndatedBookings(counts);
            if (!shouldImportUndated) {
                // Same treatment as an explicit cancel below: clear the picked
                // file so the dialog no longer looks armed with it, but leave
                // the dialog open so another file can be chosen.
                input.onResetFileInput();
                return;
            }
        }

        // Every import fully clears each store before re-adding the backup's
        // records, so the caller must be able to warn the user about the
        // existing data that is about to be destroyed, not just what's incoming.
        const existingCounts: ImportCounts = {
            accounts: deps.records.accounts.items.length,
            // Excludes the cID-0 placeholder stock every account's stocks store carries
            // (createPlaceholderStock, domain/logic.ts), or the confirmation would warn about deleting
            // existing data on an empty database.
            stocks: deps.records.stocks.items.filter((s) => s.cID > 0).length,
            bookings: deps.records.bookings.items.length,
            bookingTypes: deps.records.bookingTypes.items.length,
            // Not surfaced in the "existing data" warning — that warning is
            // about what is being destroyed, and the undated count only means
            // something for the incoming backup. Present because ImportCounts
            // requires it.
            undatedBookings: 0,
            settings: false
        };
        const shouldProceed = await input.confirmProceed(counts, existingCounts);
        if (!shouldProceed) {
            // Clear the picked file on an explicit user cancel. Without this,
            // `fileBlob` stays populated and `isFileSelected` stays true, so the
            // dialog still looks armed with the very file the user just declined
            // to import — one more OK click away from doing it anyway.
            input.onResetFileInput();
            return;
        }

        // Snapshot for rollback, taken only once the file has parsed, passed validation and been
        // confirmed: it reads the entire database into memory.
        //
        // It must still precede `setActiveAccountIdPersisted` below, because the snapshot carries
        // `activeAccountId` and the rollback restores it.
        if (!(await input.prepareRollback())) {
            input.onResetFileInput();
            return;
        }

        // buildModernImportPlan filters records by === against normalized (Number-coerced)
        // cAccountNumberID values, so activeId must be coerced the same way here — a backup
        // with string-typed IDs (e.g. hand-edited JSON) would otherwise never match and
        // leave the post-import in-memory records empty despite a successful DB write.
        // An empty accounts array (validateBackup only checks Array.isArray, not length, so
        // this passes validation) must land on the documented "no active account" sentinel
        // (README.md §2.3) instead of falling back to SM_RESTORE_ACCOUNT_ID, which would
        // otherwise point activeAccountId at an account that doesn't exist in the import.
        const activeId = backup.accounts && backup.accounts.length > 0
            ? Number(backup.accounts[0]?.cID ?? SM_RESTORE_ACCOUNT_ID)
            : INDEXED_DB.INVALID_ID;
        await setActiveAccountIdPersisted(deps, activeId);

        const plan = buildModernImportPlan({backup, activeId, normalized});
        didAttemptWrite = true;
        await deps.atomicImport(plan.descriptors);
        await deps.records.init(plan.initData, input.initMessages);

        // Only now, so a failed import leaves the settings alone too. Guarded:
        // the data is committed, and a setting must not roll it back. Before
        // the invalidations below, so the next quote load uses the new service.
        if (counts.settings) {
            try {
                await deps.applySettings(pickBackupSettings(backup.settings));
            } catch (settingsErr) {
                log("USECASES backup/import: applying the settings failed", settingsErr, "warn");
            }
        }

        deps.runtime.resetTeleport();
        deps.clearStocksPages?.();
        deps.clearHttpCache?.();

        // The import has already fully committed (DB + in-memory records) by
        // this point; a failure in these purely cosmetic follow-up steps must
        // not fall through to the catch below, which would trigger a full
        // rollback of an already-successful import.
        try {
            await input.onImported(counts);
            input.onResetFileInput();
        } catch (postCommitErr) {
            log("USECASES backup/import: post-commit notification failed", postCommitErr, "warn");
        }
    } catch (err) {
        // Announced only when it changes the value (see setActiveAccountIdPersisted).
        const announced = deps.settings.activeAccountId !== originalActiveId;
        deps.settings.activeAccountId = originalActiveId;
        // Guarded, unlike the same call on the happy path above: a rejection
        // here must not escape importDatabaseUsecase, or `onError` never runs
        // and the real reason the import failed (`err`) is replaced by a
        // storage error.
        //
        // The in-memory value is already restored on the line above, so a
        // failed persist only leaves memory and storage disagreeing until the
        // next successful write — strictly less serious than losing the error.
        if (announced) deps.settings.expectStorageEcho?.(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, originalActiveId);
        try {
            await deps.setStorage(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, originalActiveId);
        } catch (restoreErr) {
            if (announced) deps.settings.cancelStorageEcho?.(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, originalActiveId);
            log(
                "USECASES backup/import: restoring the previous active account id failed",
                restoreErr,
                "warn"
            );
        }
        const errorMessage =
            isAppError(err) ? err.message : err instanceof Error ? err.message : ERROR_DEFINITIONS.UNKNOWN_ERROR.MSG;
        await input.onError(errorMessage, didAttemptWrite);
    }
}
