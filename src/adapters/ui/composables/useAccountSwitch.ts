/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The title bar's account switcher: switching, and reverting a switch that
 * failed partway. Moved out of `TitleBar.vue` (W14 step 2) so the rollback and
 * stale-selection handling get ordinary unit tests; the component only binds
 * it to its `v-select`.
 */

import {watch} from "vue";

import {BROWSER_STORAGE} from "@/domain/constants";
import type {AccountDb, RecordsDbData, StorageValueType} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import type {AlertAdapter} from "@/adapters/driven/types";

type TFunction = (key: string) => string;

export type AccountSwitchDeps = {
    t: TFunction;
    /** The settings store, or what the switch needs of it. */
    settings: {
        activeAccountId: number;
        expectStorageEcho: (_key: string, _value: StorageValueType) => void;
        cancelStorageEcho: (_key: string, _value: StorageValueType) => void;
    };
    records: { init: (_storesDB: RecordsDbData, _messages: Record<string, string>) => Promise<void> };
    getAccountRecords: (_accountId: number) => Promise<RecordsDbData>;
    setStorage: (_key: string, _value: StorageValueType) => Promise<void>;
    feedbackError: AlertAdapter["feedbackError"];
};

/**
 * Display label for an account in the switcher, degrading gracefully. Using
 * `cIban` directly as the item title rendered an empty,
 * unselectable-looking row for a blank IBAN — and blank is explicitly
 * reachable: `initializeRecords` normalizes a missing one to `""`, and the
 * import path strips blank IBANs entirely (stripBlankAccountIban).
 */
export function accountSwitcherLabel(account: Pick<AccountDb, "cID" | "cIban" | "cSwift">): string {
    return account.cIban?.trim() || account.cSwift?.trim() || `#${account.cID}`;
}

/**
 * Must be called during a component's setup (or another effect scope): the
 * watcher below is stopped with that scope.
 */
export function useAccountSwitch(deps: AccountSwitchDeps) {
    const {t, settings, records} = deps;
    const initMessages = (): Record<string, string> => ({
        title: t("mixed.smImportOnly.title"),
        message: t("mixed.smImportOnly.message")
    });

    let accountUpdateSeq = 0;

    /**
     * The account id to revert to when a switch fails partway.
     *
     * Read once at setup and thereafter updated only on a fully successful switch —
     * which left it stale, because `settings.activeAccountId` has **three other
     * writers**, none of which touched it: the cross-context storage listener
     * (`stores/settings.ts` `applyStorageChange`, when the options page changes it),
     * `importDatabaseUsecase` via `setActiveAccountIdPersisted`, and
     * `useImportDialog`'s rollback path. If the active account changed through any
     * of those while this component stayed mounted and the user then attempted a
     * switch that failed at `setStorage`, the revert restored the account from
     * component setup — not the one that was actually active — silently moving the
     * user to a *third* account and re-hydrating the stores to match.
     *
     * The watcher below closes that. `switchInFlight` is what makes it safe: during
     * a switch the v-model has already applied the optimistic new id, and adopting
     * that as the revert target would defeat the whole mechanism. Outside a switch,
     * any change is by definition someone else's confirmed write, so following it is
     * exactly right.
     */
    let lastConfirmedAccountId = settings.activeAccountId;
    let switchInFlight = 0;

    watch(
        () => settings.activeAccountId,
        (next) => {
            if (switchInFlight === 0) {
                lastConfirmedAccountId = next;
            }
        }
    );

    /**
     * Loads records for the account the switcher has just selected.
     *
     * Persists with a bare `setStorage` rather than `settings.setActiveAccountId`,
     * deliberately — see that setter's own note. The switcher is `v-model`-bound
     * directly to `settings.activeAccountId`, so the optimistic write has already
     * happened before this runs; the setter's rollback would read that new value as
     * the "previous" one and revert to it. `lastConfirmedAccountId` above is what
     * actually knows the pre-switch account, and the catch has to revert the record
     * stores as well, which the setter knows nothing about.
     */
    const onAccountSelected = async (): Promise<void> => {
        log("COMPOSABLES useAccountSwitch: onAccountSelected");

        const seq = ++accountUpdateSeq;
        const selectedAccountId = settings.activeAccountId;

        // Suspends the `lastConfirmedAccountId` watcher for the duration of this
        // switch: `v-model` has already written the optimistic new id, and letting the
        // watcher adopt it as the revert target would make the revert a no-op.
        switchInFlight++;
        try {
            const storesDB = await deps.getAccountRecords(selectedAccountId);
            if (seq !== accountUpdateSeq) return; // stale selection

            await records.init(storesDB, initMessages());

            if (seq !== accountUpdateSeq) return; // stale selection
            // Announced so the write's late echo cannot flip activeAccountId back to
            // this account after the user has already switched on to the next one.
            // Not for a no-op write (see setActiveAccountIdPersisted).
            const announced = selectedAccountId !== lastConfirmedAccountId;
            if (announced) settings.expectStorageEcho(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, selectedAccountId);
            try {
                await deps.setStorage(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, selectedAccountId);
            } catch (persistErr) {
                if (announced) settings.cancelStorageEcho(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, selectedAccountId);
                throw persistErr;
            }
            lastConfirmedAccountId = selectedAccountId;
        } catch (err) {
            // v-model already applied the optimistic switch to settings.activeAccountId
            // before this handler ran. records.init() may have already succeeded and
            // re-hydrated the store with the newly-selected account's data even though a
            // later step (setStorage) then failed. Revert both settings AND records back
            // to the previously confirmed account, or a subsequent add (booking/stock)
            // would be persisted under the reverted account id while appearing spliced
            // into the other account's still-loaded in-memory list.
            if (seq === accountUpdateSeq) {
                settings.activeAccountId = lastConfirmedAccountId;
                try {
                    const revertStoresDB = await deps.getAccountRecords(lastConfirmedAccountId);
                    if (seq === accountUpdateSeq) {
                        await records.init(revertStoresDB, initMessages());
                    }
                } catch (revertErr) {
                    log("COMPOSABLES useAccountSwitch: failed to restore records after account-switch failure", revertErr, "error");
                }
            }
            await deps.feedbackError(t("views.titleBar.updateErrorTitle"), err, {});
        } finally {
            switchInFlight--;
        }
    };

    return {onAccountSelected};
}
