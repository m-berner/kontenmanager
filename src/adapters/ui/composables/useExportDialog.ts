/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {computed, onUnmounted, ref} from "vue";

import {createExportFilename, exportDatabaseUsecase} from "@/app/usecases/backup";
import type {RuntimePort} from "@/app/usecases/ports";

import {isConfirmDialogBusyError} from "@/domain/errors";
import type {StorageDataType} from "@/domain/types";
import {localIsoDate, log} from "@/domain/utils/utils";

import type {Adapters, AlertAdapter, BrowserAdapter, DatabaseAdapter} from "@/adapters/driven/types";

type TFunction = (key: string, params?: Record<string, unknown>) => string;
type ImportExportService = Adapters["importExportAdapter"];

export function useExportDatabaseDialogController(input: {
    t: TFunction;
    runtime: RuntimePort;
    services: {
        browserAdapter: BrowserAdapter;
        alertAdapter: AlertAdapter;
        importExportAdapter: ImportExportService;
        // Narrowed with `Pick`, matching `useImportDialog`'s own
        // `Pick<DatabaseAdapter, "atomicImport" | "getAllRecords">`. The export
        // reads the whole database in one transaction and needs nothing else.
        databaseAdapter: Pick<DatabaseAdapter, "getAllRecords">;
    };
    /** The current settings, read when the export runs. */
    getSettings: () => StorageDataType;
    /**
     * Called after an export that was not cancelled, to record its time for
     * the backup reminder. A failure here is logged, not reported: the backup
     * itself succeeded.
     */
    recordExport?: () => Promise<void>;
}) {
    const encrypt = ref(false);
    const password = ref("");
    const passwordRepeat = ref("");

    // The same helper the usecase documents as the source of the filename. The LOCAL day
    // (localIsoDate), not toISOString()'s UTC day.
    const buildFilename = (): string => createExportFilename(localIsoDate());

    // `run()` re-derives its own filename (below) rather than reusing this
    // one, so the file written always carries the date it was written on,
    // even for a dialog left open across midnight.
    const filename = buildFilename();

    // The preview is re-derived on a coarse timer for the same reason, so it
    // matches what a click on OK would write right now.
    const displayFilename = ref(filename);
    const dialogText = computed(() =>
        input.t("components.dialogs.exportDatabase.text", {filename: displayFilename.value})
    );
    const filenameRefreshTimer = setInterval(() => {
        displayFilename.value = buildFilename();
    }, 60_000);
    onUnmounted(() => clearInterval(filenameRefreshTimer));

    // `alerts.confirm()` REJECTS rather than resolving false when a confirmation is
    // already open, and that rejection means "not confirmed", as in
    // `useMenu.confirmDestructive`. Only that rejection is absorbed; a sink that could
    // not present the confirmation at all still propagates.
    async function askUser(
        title: string,
        message: string,
        confirm: {confirmText: string; cancelText: string; type: "warning" | "info"}
    ): Promise<boolean> {
        try {
            return !!(await input.services.alertAdapter.feedbackConfirm?.(title, [message], {confirm}));
        } catch (err) {
            if (isConfirmDialogBusyError(err)) {
                log("COMPOSABLES useExportDialog: a confirmation is already open", err, "warn");
                return false;
            }
            throw err;
        }
    }

    async function run(): Promise<void> {
        const exportFilename = buildFilename();

        const result = await exportDatabaseUsecase(
            {
                databaseAdapter: input.services.databaseAdapter,
                browserAdapter: input.services.browserAdapter,
                importExportAdapter: input.services.importExportAdapter,
                runtime: input.runtime
            },
            {
                filename: exportFilename,
                settings: input.getSettings(),
                // Not `|| undefined`: an empty password must fail, not write a plain file.
                password: encrypt.value ? password.value : undefined,
                notifyEstimatedSize: async (estimatedSizeKb) => {
                    await input.services.alertAdapter.feedbackInfo(
                        input.t("components.dialogs.exportDatabase.largeFileTitle"),
                        input.t("components.dialogs.exportDatabase.messages.estimatedSize", {
                            size: estimatedSizeKb.toFixed(2)
                        })
                    );
                },
                confirmLargeFile: (estimatedSizeKb) => askUser(
                    input.t("components.dialogs.exportDatabase.largeFileTitle"),
                    input.t("components.dialogs.exportDatabase.messages.toBig", {
                        size: estimatedSizeKb.toFixed(2)
                    }),
                    {
                        confirmText: input.t("components.dialogs.exportDatabase.continue"),
                        cancelText: input.t("components.dialogs.exportDatabase.cancel"),
                        type: "warning"
                    }
                ),
                confirmWritten: (writtenFilename) => askUser(
                    input.t("components.dialogs.exportDatabase.title"),
                    input.t("components.dialogs.exportDatabase.messages.confirmSaved", {
                        filename: writtenFilename
                    }),
                    {
                        confirmText: input.t("components.dialogs.exportDatabase.saved"),
                        cancelText: input.t("components.dialogs.exportDatabase.notSaved"),
                        type: "info"
                    }
                )
            }
        );

        if (!result.cancelled && input.recordExport) {
            try {
                await input.recordExport();
            } catch (err) {
                log("COMPOSABLES useExportDialog: recording the export time failed", err, "warn");
            }
        }
    }

    return {filename, dialogText, encrypt, password, passwordRepeat, run};
}
