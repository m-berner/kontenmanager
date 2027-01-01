/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {computed, ref, shallowRef} from "vue";

import {importDatabaseUsecase} from "@/app/usecases/backup";
import {
    type RecordsLike,
    setActiveAccountIdPersisted,
    toRecordsPort,
    toSettingsPort
} from "@/app/usecases/portAdapters";
import type {RuntimePort, SettingsPort} from "@/app/usecases/ports";

import {INDEXED_DB} from "@/domain/constants";
import {ERROR_DEFINITIONS, isAppError, isConfirmDialogBusyError} from "@/domain/errors";
import {ENCRYPTED_BACKUP_FORMAT} from "@/domain/importExport/encryptedBackup";
import type {BackupSettings, RecordOperation, RollbackData, StorageValueType} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import type {Adapters, AlertAdapter, BrowserAdapter, DatabaseAdapter} from "@/adapters/driven/types";

type TFunction = (key: string, params?: Record<string, unknown>) => string;
type RuntimeLike = RuntimePort & {
    // Used by CompanyContent to decide whether online data needs loading.
    // After importing a backup, we must invalidate this in-memory cache.
    clearStocksPages?: () => void;
};
type SettingsLike = SettingsPort;
type ImportExportService = Adapters["importExportAdapter"];
type FetchService = Adapters["fetchAdapter"];

export function useImportDatabaseDialogController(input: {
    t: TFunction;
    runtime: RuntimeLike;
    settings: SettingsLike;
    records: RecordsLike;
    services: {
        browserAdapter: BrowserAdapter;
        alertAdapter: AlertAdapter;
        storageAdapter: () => { setStorage: (_key: string, _value: StorageValueType) => Promise<void> };
        importExportAdapter: ImportExportService;
        databaseAdapter: Pick<DatabaseAdapter, "atomicImport" | "getAllRecords">;
        fetchAdapter?: FetchService;
    };
    /** Applies the settings of the backup, after its data has been written. */
    applySettings: (_settings: BackupSettings) => Promise<void>;
    /**
     * Called once the import is confirmed and about to write. The import
     * replaces every store, so the dialog withdraws a pending undo of an
     * earlier deletion here: run afterwards, it would write old rows into the
     * new data.
     */
    onBeforeWrite?: () => void;
}) {
    const files = ref<File[] | File | null>(null);
    // Shallow: onChange compares it with the chosen file, and a proxy would never be equal.
    const fileBlob = shallowRef<Blob>(new Blob());
    const fileInputKey = ref(0);

    /** The chosen file is password-protected, so the dialog shows the password field. */
    const isEncrypted = ref(false);
    const password = ref("");

    const isFileSelected = computed(() => fileBlob.value.size > 0);

    const clearPassword = () => {
        isEncrypted.value = false;
        password.value = "";
    };

    const resetFileInput = () => {
        clearPassword();
        fileBlob.value = new Blob();
        files.value = null;
        fileInputKey.value++;
    };

    const validateFile = (file: File): string | null => {
        if (file.size === 0) return input.t("components.dialogs.importDatabase.messages.emptyFile");
        if (file.size > INDEXED_DB.MAX_FILE_SIZE) return input.t("components.dialogs.importDatabase.messages.fileToLarge");
        // Lower-cased before comparing. The two checks above are content-based
        // and cannot reject a good file; this one is a string comparison, and
        // case-sensitively it rejected `backup.JSON` — which Windows users can
        // easily produce — as an "invalid suffix" despite perfectly valid
        // content.
        if (!file.name.toLowerCase().endsWith(".json")) return input.t("components.dialogs.importDatabase.messages.invalidSuffix");
        return null;
    };

    /**
     * Looks only at the start of the file, where the export writes the format
     * name, so a large backup is not read twice. A file this does not
     * recognize is still found by the import itself (`onPasswordRejected`).
     */
    const looksEncrypted = async (file: File): Promise<boolean> => {
        try {
            return (await file.slice(0, 256).text()).includes(`"${ENCRYPTED_BACKUP_FORMAT}"`);
        } catch (err) {
            log("COMPOSABLES useImportDialog: reading the start of the file failed", err, "warn");
            return false;
        }
    };

    const onChange = async (selectedFile: File | File[] | null): Promise<void> => {
        clearPassword();
        if (selectedFile === null) {
            fileBlob.value = new Blob();
            return;
        }

        const file = Array.isArray(selectedFile) ? selectedFile[0] : selectedFile;
        if (!file) {
            fileBlob.value = new Blob();
            return;
        }

        const validationError = validateFile(file);
        if (validationError) {
            await input.services.browserAdapter.showSystemNotification(
                input.t("components.dialogs.importDatabase.title"),
                validationError
            );
            resetFileInput();
            return;
        }

        fileBlob.value = file;

        const encrypted = await looksEncrypted(file);
        // Another file may have been chosen in the meantime.
        if (fileBlob.value === file) isEncrypted.value = encrypted;
    };

    const toImportRecords = <T, >(data: T[]): RecordOperation[] =>
        data.map((rec) => ({type: "add" as const, data: rec}));

    const countsToSummary = (counts: {
        accounts: number;
        stocks: number;
        bookings: number;
        bookingTypes: number;
        settings: boolean
    }): string => {
        return [
            `${counts.accounts} ${input.t("components.dialogs.importDatabase.messages.importInfo.account")}`,
            `${counts.stocks} ${input.t("components.dialogs.importDatabase.messages.importInfo.stock")}`,
            `${counts.bookings} ${input.t("components.dialogs.importDatabase.messages.importInfo.booking")}`,
            `${counts.bookingTypes} ${input.t("components.dialogs.importDatabase.messages.importInfo.bookingType")}`,
            // Says so, since settings are applied without asking.
            ...(counts.settings ? [input.t("components.dialogs.importDatabase.messages.importInfo.settings")] : [])
        ].join("\n");
    };

    const createRollbackPoint = async (): Promise<RollbackData | null> => {
        try {
            // Read straight from IndexedDB, NOT from the in-memory stores: they
            // hold only the *active* account's bookings/bookingTypes/stocks,
            // while restoreFromRollback below re-adds this snapshot after a
            // GLOBAL `clear` of each store, so a store snapshot would lose every
            // other account's records on a failed import. The DB read also
            // leaves out the in-memory-only placeholder stock (cID 0,
            // createPlaceholderStock). The rows are fresh deserialized objects,
            // so no cloning is needed.
            const db = await input.services.databaseAdapter.getAllRecords();
            return {
                accounts: db.accountsDB,
                stocks: db.stocksDB,
                bookingTypes: db.bookingTypesDB,
                bookings: db.bookingsDB,
                activeAccountId: input.settings.activeAccountId
            };
        } catch (err) {
            const errorMessage =
                isAppError(err) ? err.message : err instanceof Error ? err.message : ERROR_DEFINITIONS.UNKNOWN_ERROR.MSG;
            log("COMPONENTS DIALOGS ImportDatabase: Failed to create the rollback point", errorMessage);
            return null;
        }
    };

    const restoreFromRollback = async (rollbackData: RollbackData): Promise<boolean> => {
        const {setStorage} = input.services.storageAdapter();
        const atomicImport = input.services.databaseAdapter.atomicImport;

        try {
            log("COMPONENTS DIALOGS ImportDatabase: Starting rollback");

            await atomicImport([
                {
                    storeName: INDEXED_DB.STORE.ACCOUNTS.NAME,
                    operations: [{type: "clear"}, ...toImportRecords(rollbackData.accounts)]
                },
                {
                    storeName: INDEXED_DB.STORE.BOOKING_TYPES.NAME,
                    operations: [{type: "clear"}, ...toImportRecords(rollbackData.bookingTypes)]
                },
                {
                    storeName: INDEXED_DB.STORE.STOCKS.NAME,
                    operations: [{type: "clear"}, ...toImportRecords(rollbackData.stocks)]
                },
                {
                    storeName: INDEXED_DB.STORE.BOOKINGS.NAME,
                    operations: [{type: "clear"}, ...toImportRecords(rollbackData.bookings)]
                }
            ]);
        } catch (err) {
            await input.services.alertAdapter.feedbackError(input.t("components.dialogs.importDatabase.title"), err, {
                data: "Rollback failed"
            });
            return false;
        }

        try {
            // These are post-DB-restore steps, like records.init() below: the DB write above is
            // already committed, so a failure here must not be reported as "Rollback failed", which
            // would wrongly suggest the DB itself is still corrupted.
            //
            // Through `setActiveAccountIdPersisted`, not a bare ref assignment followed by
            // `setStorage`: it reverts the in-memory value when the write fails, so the two can never
            // diverge.
            await setActiveAccountIdPersisted(
                {settings: input.settings, setStorage},
                rollbackData.activeAccountId
            );

            // The DB above is restored in full (every account), but the
            // in-memory stores hold only the ACTIVE account's bookings/
            // bookingTypes/stocks — the same contract getAccountRecords and
            // buildModernImportPlan's initData follow. Filter here, or the
            // other accounts' rows would be spliced into the active account's
            // lists and counted in its balances.
            //
            // Rows are re-hydrated RAW, like app boot (getAccountRecords ->
            // records.init; see toRecordsPort), not re-sanitized through
            // validateBooking/applyBookingRoleInvariants: they came out of
            // IndexedDB, and re-sanitizing could make the store disagree with
            // the rows just restored verbatim above (e.g. a booking type whose
            // role changed after the booking was written).
            const activeId = rollbackData.activeAccountId;
            const activeBookingTypes = rollbackData.bookingTypes.filter(
                (bt) => bt.cAccountNumberID === activeId
            );

            await input.records.init(
                {
                    accountsDB: rollbackData.accounts,
                    bookingsDB: rollbackData.bookings.filter((b) => b.cAccountNumberID === activeId),
                    bookingTypesDB: activeBookingTypes,
                    stocksDB: rollbackData.stocks.filter(
                        (s) => s.cAccountNumberID === activeId
                    )
                },
                {
                    title: input.t("mixed.smImportOnly.title"),
                    message: input.t("mixed.smImportOnly.message")
                }
            );

            // Ensure UI triggers online reload when returning to CompanyContent.
            input.runtime.clearStocksPages?.();

            log("COMPONENTS DIALOGS ImportDatabase: Rollback completed successfully");
        } catch (err) {
            // The database was already restored successfully above (the
            // `atomicImport` in the first try block committed). This failure
            // only affects re-hydrating the in-memory stores from that
            // already-correct data, so it must not be reported as a failed
            // rollback (that would wrongly suggest the DB is still corrupted).
            log(
                "COMPONENTS DIALOGS ImportDatabase: Rollback DB restore succeeded but in-memory re-hydration failed",
                err,
                "warn"
            );
            await input.services.alertAdapter.feedbackError(input.t("components.dialogs.importDatabase.title"), err, {
                data: "Rollback DB restore succeeded, in-memory re-hydration failed"
            });
            return true;
        }

        return true;
    };

    /**
     * Asks one of the import's two confirmations.
     *
     * `alerts.confirm()` REJECTS rather than resolving false when a confirmation
     * dialog is already open (see `stores/alerts.ts`), and that rejection means
     * "not confirmed" — `useMenu.confirmDestructive` states the contract. Letting
     * it propagate would run a rollback and report a failed import.
     *
     * Only that specific rejection is absorbed. `ALERTS.SINK_UNAVAILABLE` — the
     * confirmation could not be presented at all — is a real failure and must
     * not be read as a "no"; it propagates.
     */
    async function askConfirmation(title: string, message: string): Promise<boolean> {
        try {
            return !!(await input.services.alertAdapter.feedbackConfirm?.(title, message, {
                confirm: {
                    confirmText: input.t("components.dialogs.importDatabase.confirmOk"),
                    cancelText: input.t("components.dialogs.importDatabase.confirmCancel"),
                    type: "warning"
                }
            }));
        } catch (err) {
            if (isConfirmDialogBusyError(err)) {
                log("COMPOSABLES useImportDialog: a confirmation is already open", err, "warn");
                return false;
            }
            throw err;
        }
    }

    async function runImport(): Promise<void> {
        const {setStorage} = input.services.storageAdapter();
        const atomicImport = input.services.databaseAdapter.atomicImport;

        // Filled by `prepareRollback` below, which the usecase calls once the
        // file has parsed, passed validation and been confirmed, so a bad file
        // or a declined confirmation costs no whole-database read.
        let rollbackData: RollbackData | null = null;

        const prepareRollback = async (): Promise<boolean> => {
            input.onBeforeWrite?.();
            rollbackData = await createRollbackPoint();
            if (rollbackData) return true;

            await input.services.alertAdapter.feedbackInfo(
                input.t("components.dialogs.importDatabase.title"),
                input.services.browserAdapter.getMessage("xx_db_no_rollback")
            );
            return false;
        };

        // Keeps the two rollback paths below from both running for one failed import: `onError` rolls
        // back and reports, and so does the outer catch, and nothing in the types says that
        // `importDatabaseUsecase` cannot both invoke `onError` and throw. A second restore would do no
        // harm to the data, but it is slow and reports twice.
        //
        // It also returns `false` when there is no snapshot yet: the failure happened before
        // `prepareRollback` ran, so nothing was written.
        let rollbackAttempted = false;
        const rollbackOnce = async (): Promise<boolean> => {
            if (rollbackAttempted || !rollbackData) return false;
            rollbackAttempted = true;
            return restoreFromRollback(rollbackData);
        };

        try {
            await importDatabaseUsecase(
                {
                    importExportAdapter: input.services.importExportAdapter,
                    atomicImport,
                    records: toRecordsPort(input.records),
                    settings: toSettingsPort(input.settings),
                    runtime: input.runtime,
                    setStorage,
                    applySettings: input.applySettings,
                    clearStocksPages: input.runtime.clearStocksPages,
                    clearHttpCache: input.services.fetchAdapter?.clearCache
                },
                {
                    fileBlob: fileBlob.value,
                    password: password.value,
                    initMessages: {
                        title: input.t("mixed.smImportOnly.title"),
                        message: input.t("mixed.smImportOnly.message")
                    },
                    onResetFileInput: resetFileInput,
                    onInvalidBackup: async () => {
                        await input.services.alertAdapter.feedbackError(
                            input.t("components.dialogs.importDatabase.title"),
                            input.services.browserAdapter.getMessage("xx_invalid_backup"),
                            {}
                        );
                    },
                    onPasswordRejected: async (reason) => {
                        isEncrypted.value = true;
                        // rateLimitMs: 0, so a second wrong password is reported too.
                        await input.services.alertAdapter.feedbackError(
                            input.t("components.dialogs.importDatabase.title"),
                            input.t(reason === "missing"
                                ? "components.dialogs.importDatabase.messages.passwordMissing"
                                : "components.dialogs.importDatabase.messages.passwordWrong"),
                            {rateLimitMs: 0}
                        );
                    },
                    onOversoldStocks: async (companies) => {
                        await input.services.alertAdapter.feedbackError(
                            input.t("components.dialogs.importDatabase.title"),
                            [
                                input.t("components.dialogs.importDatabase.messages.oversold"),
                                companies.join(", ")
                            ],
                            {}
                        );
                    },
                    confirmUndatedBookings: async (counts) => {
                        // A separate, earlier dialog rather than an extra line
                        // in the import confirmation below: this one is about
                        // the quality of the incoming file, the other about
                        // destroying the existing database, and folding them
                        // together would make a single OK mean both.
                        return await askConfirmation(
                            input.t("components.dialogs.importDatabase.confirmUndatedTitle"),
                            input.t("components.dialogs.importDatabase.confirmUndatedWarning", {
                                count: counts.undatedBookings,
                                total: counts.bookings
                            })
                        );
                    },
                    confirmProceed: async (counts, existingCounts) => {
                        const hasExistingData =
                            existingCounts.accounts > 0 ||
                            existingCounts.stocks > 0 ||
                            existingCounts.bookings > 0 ||
                            existingCounts.bookingTypes > 0;
                        // Deliberately doesn't also list existingCounts: showing
                        // two count blocks side by side (what's about to be
                        // imported vs. what's about to be deleted) read as if
                        // the import would somehow leave both behind, when only
                        // the first survives. A short note is enough — the
                        // user is about to overwrite their own data, not being
                        // asked to reconcile two datasets.
                        const summary = hasExistingData
                            ? [
                                countsToSummary(counts),
                                input.t("components.dialogs.importDatabase.confirmExistingDataWarning")
                            ].join("\n")
                            : countsToSummary(counts);
                        return await askConfirmation(
                            input.t("components.dialogs.importDatabase.confirmImportTitle"),
                            summary
                        );
                    },
                    onImported: async (counts) => {
                        await input.services.alertAdapter.feedbackInfo(
                            input.t("components.dialogs.importDatabase.title"),
                            countsToSummary(counts)
                        );
                    },
                    prepareRollback,
                    onError: async (message, didAttemptWrite) => {
                        // Only restore when the import actually reached
                        // `atomicImport`. A failure before it (a rejected file,
                        // non-object JSON, a rejected `setStorage`) wrote nothing,
                        // so there is nothing to roll back.
                        const restored = didAttemptWrite ? await rollbackOnce() : false;
                        await input.services.alertAdapter.feedbackError(
                            input.t("components.dialogs.importDatabase.title"),
                            message,
                            {data: "IMPORT_DATABASE_PROCESS"}
                        );
                        if (restored) {
                            await input.services.alertAdapter.feedbackInfo(
                                input.t("components.dialogs.importDatabase.title"),
                                input.services.browserAdapter.getMessage("xx_db_rollback")
                            );
                        }
                    }
                }
            );
        } catch (err) {
            // Fallback path: importDatabaseUsecase's `onError` already attempted
            // a rollback above, so this is only meant to run if that attempt (or
            // the alert it showed) itself threw. `rollbackOnce` enforces that
            // rather than assuming it — see its declaration.
            try {
                const restored = await rollbackOnce();
                if (restored) {
                    await input.services.alertAdapter.feedbackInfo(
                        input.t("components.dialogs.importDatabase.title"),
                        input.services.browserAdapter.getMessage("xx_db_rollback")
                    );
                }
            } catch (rollbackErr) {
                await input.services.alertAdapter.feedbackError(
                    input.t("components.dialogs.importDatabase.title"),
                    rollbackErr,
                    {}
                );
            }
            throw err;
        }
    }

    return {
        files,
        fileBlob,
        fileInputKey,
        isFileSelected,
        isEncrypted,
        password,
        resetFileInput,
        onChange,
        runImport
    };
}
