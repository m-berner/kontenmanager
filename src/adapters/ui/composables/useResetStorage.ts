/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The "reset settings" action behind Ctrl+Alt+R on the home view. Kept out
 * of `HomeContent.vue` so its guards, the account re-adoption and
 * the failure paths get ordinary unit tests; the component only registers the
 * shortcut.
 */

import {setActiveAccountIdPersisted} from "@/app/usecases/portAdapters";
import type {SettingsPort} from "@/app/usecases/ports";

import {BROWSER_STORAGE} from "@/domain/constants";
import {isConfirmDialogBusyError} from "@/domain/errors";
import {STARTUP_PIN_KEY} from "@/domain/startupPin";
import type {RecordsDbData, StorageDataType, StorageValueType} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import type {AlertAdapter, DatabaseAdapter} from "@/adapters/driven/types";

type TFunction = (key: string) => string;

export type ResetStorageDeps = {
    t: TFunction;
    runtime: { dialogVisibility: boolean; resetTeleport: () => void };
    settings: SettingsPort & { lastExport: number; load: () => Promise<void> };
    records: { init: (_storesDB: RecordsDbData, _messages: Record<string, string>) => Promise<void> };
    alertAdapter: Pick<AlertAdapter, "feedbackConfirm" | "feedbackError" | "feedbackInfo">;
    databaseAdapter: Pick<DatabaseAdapter, "getAccountRecords">;
    storage: {
        clearStorage: () => Promise<void>;
        getStorage: (_keys: string[]) => Promise<StorageDataType>;
        installStorageLocal: () => Promise<void>;
        setStorage: (_key: string, _value: StorageValueType) => Promise<void>;
    };
};

export function useResetStorage(deps: ResetStorageDeps) {
    const {t, runtime, settings, records} = deps;

    /**
     * Resets the application storage to its initial state.
     * Clears all data and re-installs default local storage values.
     * Asks for explicit confirmation first, since this is destructive and
     * triggered by a global keyboard shortcut that is easy to hit by accident.
     *
     * @async
     * @returns {Promise<void>}
     */
    const onResetStorage = async (): Promise<void> => {
        // A global `window` keydown listener fires whatever is on screen,
        // including an open record dialog (`runtime.dialogVisibility`).
        // Resetting under it would leave the dialog bound to ids of another
        // account, and submitting it would write a cross-account reference. So
        // the shortcut is ignored, the same treatment `isConfirmDialogBusyError`
        // below gives an already-open confirmation.
        if (runtime.dialogVisibility) {
            log("COMPOSABLES useResetStorage: a dialog is open, ignoring Ctrl+Alt+R", undefined, "warn");
            return;
        }

        // Handled here rather than left to `useKeyboardShortcuts`' wrapper, whose blanket catch cannot
        // tell "a confirmation was already open" from "the confirmation could not be presented at all"
        // and logs both at `warn`.
        //
        // The busy rejection means "not confirmed" and returns quietly, matching
        // `useMenu.confirmDestructive`; anything else is a real failure and is reported.
        let confirmed: boolean | void;
        try {
            confirmed = await deps.alertAdapter.feedbackConfirm(
                    t("views.homeContent.resetStorage.confirmTitle"),
                    t("views.homeContent.resetStorage.confirmMessage"),
                    {
                        confirm: {
                            confirmText: t("views.homeContent.resetStorage.confirmOk"),
                            cancelText: t("views.homeContent.resetStorage.confirmCancel"),
                            type: "warning"
                        }
                    }
            );
        } catch (err) {
            if (isConfirmDialogBusyError(err)) {
                log("COMPOSABLES useResetStorage: a confirmation is already open", err, "warn");
                return;
            }
            await deps.alertAdapter.feedbackError(t("views.homeContent.resetStorage.confirmTitle"), err, {});
            return;
        }

        if (!confirmed) return;

        try {
            // The last-export time records a fact about the data, not a preference:
            // a settings reset must not make the backup reminder claim that no
            // backup was ever made. The remembered FX rates are the same kind of
            // fact — the last stage of the rate fallback — and are kept too. So is
            // the startup PIN: removing it needs the PIN itself (options page).
            const lastExport = settings.lastExport;
            const fxKey = BROWSER_STORAGE.LAST_FX_RATES.key;
            const kept = await deps.storage.getStorage([fxKey, STARTUP_PIN_KEY]);
            const lastFxRates = kept[fxKey];
            const startupPin = (kept as Record<string, unknown>)[STARTUP_PIN_KEY];
            await deps.storage.clearStorage();
            // First, so that nothing that fails below leaves the app without its lock.
            if (startupPin !== undefined) {
                await deps.storage.setStorage(STARTUP_PIN_KEY, startupPin as StorageValueType);
            }
            await deps.storage.installStorageLocal();
            if (lastExport > 0) {
                await deps.storage.setStorage(BROWSER_STORAGE.LAST_EXPORT.key, lastExport);
            }
            if (lastFxRates !== undefined) {
                await deps.storage.setStorage(fxKey, lastFxRates);
            }

            // Re-hydrate before reporting success. Only browser.storage.local is
            // reset here, IndexedDB is untouched, so the record stores would
            // otherwise still hold the previous account's rows while
            // `activeAccountId` is back at -1, and a later write would stamp
            // cAccountNumberID -1 onto its row.
            //
            // settings.load() re-reads the freshly seeded storage deterministically
            // rather than waiting on the async onChanged listener, so the id used below
            // is the one that was actually persisted.
            await settings.load();

            // getAccountRecords returns EVERY account regardless of the id passed
            // (findAll), so this first read doubles as "which accounts still exist?".
            const initialRecords = await deps.databaseAdapter.getAccountRecords(settings.activeAccountId);
            const fallbackAccountId = initialRecords.accountsDB[0]?.cID;

            // "No account selected" while accounts still exist is a dead end: TitleBar's switcher is
            // the only way to choose one. Adopt the first account, like deleteActiveAccountUsecase
            // does.
            const needsAdoption =
                    settings.activeAccountId <= 0 && fallbackAccountId !== undefined;

            // Through setActiveAccountIdPersisted, which reverts the in-memory id
            // itself when the write fails (back to -1, a normal "no account"
            // state), so memory and storage never disagree. The error is
            // captured rather than thrown here, so records.init below still runs
            // and keeps the stores consistent with wherever the id ended up.
            let persistError: unknown;
            if (needsAdoption) {
                try {
                    await setActiveAccountIdPersisted({settings, setStorage: deps.storage.setStorage}, fallbackAccountId);
                } catch (err) {
                    persistError = err;
                }
            }
            const adopted = needsAdoption && persistError === undefined;

            // Re-read only when adoption actually took hold: the first read carried no
            // bookings/stocks/booking types, because findByAccount(-1) matches
            // nothing — which is also the correct snapshot for a reverted id.
            const storesDB = adopted
                    ? await deps.databaseAdapter.getAccountRecords(fallbackAccountId)
                    : initialRecords;

            // The confirmation above yields to the event loop, so a dialog could have opened since the
            // dialogVisibility guard. Close it before the stores it is bound to are replaced, as every
            // other usecase does that changes an account/stock/booking under it.
            runtime.resetTeleport();
            await records.init(storesDB, {
                title: t("mixed.smImportOnly.title"),
                message: t("mixed.smImportOnly.message")
            });

            if (persistError !== undefined) throw persistError;

            await deps.alertAdapter.feedbackInfo(
                    t("views.homeContent.resetStorage.confirmTitle"),
                    t("views.homeContent.resetStorage.successMessage")
            );
        } catch (err) {
            await deps.alertAdapter.feedbackError(
                    t("views.homeContent.resetStorage.confirmTitle"),
                    err,
                    {}
            );
        }
    };

    return {onResetStorage};
}
