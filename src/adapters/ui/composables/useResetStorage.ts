/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The "reset settings" action behind Ctrl+Alt+R on the home view. Moved out
 * of `HomeContent.vue` (W14 step 2) so its guards, the account re-adoption and
 * the failure paths get ordinary unit tests; the component only registers the
 * shortcut.
 */

import {setActiveAccountIdPersisted} from "@/app/usecases/portAdapters";
import type {SettingsPort} from "@/app/usecases/ports";

import {BROWSER_STORAGE} from "@/domain/constants";
import {isConfirmDialogBusyError} from "@/domain/errors";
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
        // A global `window` keydown listener (useKeyboardShortcuts) fires
        // regardless of what else is on screen, including a teleported
        // AddBooking/UpdateBooking/... dialog (`runtime.dialogVisibility`). Without
        // this guard, confirming the reset while such a dialog was open swapped the
        // active account and re-initialized the record stores underneath it — the
        // dialog itself stayed open, bound to booking-type ids and an account id
        // that no longer matched `settings.activeAccountId`, so submitting it wrote
        // a cross-account reference nothing downstream validates against. Silently
        // ignoring the shortcut here, not presenting the confirmation at all, is
        // the same treatment `isConfirmDialogBusyError` below gives an
        // already-open confirmation.
        if (runtime.dialogVisibility) {
            log("COMPOSABLES useResetStorage: a dialog is open, ignoring Ctrl+Alt+R", undefined, "warn");
            return;
        }

        // Handled here rather than left to `useKeyboardShortcuts`' wrapper. That
        // wrapper's `Promise.resolve(handler()).catch(...)` is a *blanket* catch —
        // correct for its own purpose (an async handler behind a synchronous type must
        // not produce an unhandled rejection), but it cannot tell "a confirmation was
        // already open" from "the confirmation could not be presented at all", and it
        // logs both at `warn` and moves on. Absorbing the second one there would undo
        // the distinction `alertAdapter.getAlertSinkOrThrow` exists to create.
        //
        // So: the busy rejection means "not confirmed" and returns quietly, matching
        // `useMenu.confirmDestructive`; anything else is a real failure and is
        // reported. Nothing hostile reaches the blanket catch, which stays the safety
        // net for genuinely unexpected rejections.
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
            // fact — the last stage of the rate fallback (W8) — and are kept too.
            const lastExport = settings.lastExport;
            const fxKey = BROWSER_STORAGE.LAST_FX_RATES.key;
            const lastFxRates = (await deps.storage.getStorage([fxKey]))[fxKey];
            await deps.storage.clearStorage();
            await deps.storage.installStorageLocal();
            if (lastExport > 0) {
                await deps.storage.setStorage(BROWSER_STORAGE.LAST_EXPORT.key, lastExport);
            }
            if (lastFxRates !== undefined) {
                await deps.storage.setStorage(fxKey, lastFxRates);
            }

            // Re-hydrate before reporting success. Only browser.storage.local is reset
            // here — IndexedDB is untouched — so without this the app was left
            // internally inconsistent while claiming the reset had worked:
            // settings.activeAccountId went back to -1 (via the storage-change
            // listener), but the record stores still held the previous account's
            // bookings/stocks/booking types. `records.isDepot` then reads false and
            // hides the Company nav while that depot's data is still listed, and any
            // subsequent write stamps cAccountNumberID: -1 onto the row — which
            // addBookingUsecase/addStockUsecase now reject outright, but which used to
            // create an orphan that blocks every future export.
            //
            // settings.load() re-reads the freshly seeded storage deterministically
            // rather than waiting on the async onChanged listener, so the id used below
            // is the one that was actually persisted.
            await settings.load();

            // getAccountRecords returns EVERY account regardless of the id passed
            // (findAll), so this first read doubles as "which accounts still exist?".
            const initialRecords = await deps.databaseAdapter.getAccountRecords(settings.activeAccountId);
            const fallbackAccountId = initialRecords.accountsDB[0]?.cID;

            // Landing on the "no account selected" sentinel while accounts still exist
            // is a dead end, not a neutral state: TitleBar's switcher is the only way to
            // choose an account, and the app has no other route back to one. Adopt the
            // first account the same way deleteActiveAccountUsecase already does, so the
            // reset ends on a usable selection instead of an unreachable one.
            const needsAdoption =
                    settings.activeAccountId <= 0 && fallbackAccountId !== undefined;

            // Through setActiveAccountIdPersisted, not a bare `settings.activeAccountId
            // = id; await setStorage(...)` pair. That pairing had no rollback: if the
            // write rejected, memory held the adopted id while storage still held -1,
            // and the throw escaped before reaching records.init below — leaving the
            // record stores holding whatever they had before this reset attempt while
            // settings.activeAccountId claimed a different, unpersisted account.
            // setActiveAccountIdPersisted reverts the in-memory value itself on
            // failure (back to -1 here, a normal "no account selected" state — unlike
            // deleteActiveAccountUsecase's forced-forward case, the previous id is not
            // a deleted account), so the two can never diverge; captured rather than
            // caught-and-dropped so it still surfaces after records.init keeps the
            // stores consistent with wherever the id actually ended up.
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

            // Belt-and-braces alongside the dialogVisibility guard above: the
            // `await deps.alertAdapter.feedbackConfirm` earlier in this handler yields to
            // the event loop, so a dialog could in principle open during that window
            // even though none was open when this handler started. Closing it here,
            // right before the stores it was bound to are replaced, matches every
            // other usecase that mutates an account/stock/booking under it.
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
