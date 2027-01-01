/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";

import {BROWSER_STORAGE, ERROR_CATEGORY} from "@/domain/constants";
import {STARTUP_PIN_KEY} from "@/domain/startupPin";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import type {RecordsDbData} from "@/domain/types";
import {useResetStorage} from "@/adapters/ui/composables/useResetStorage";

const ACTIVE = BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key;
const LAST_EXPORT = BROWSER_STORAGE.LAST_EXPORT.key;
const LAST_FX = BROWSER_STORAGE.LAST_FX_RATES.key;

/** Records as getAccountRecords returns them: every account, plus the asked account's rows. */
const recordsFor = (accountId: number, accountIds = [4, 9]) => ({
    accountsDB: accountIds.map((cID) => ({cID})),
    bookingsDB: accountId > 0 ? [{cID: 1, cAccountNumberID: accountId}] : []
}) as unknown as RecordsDbData;

function setup(opts: {
    dialogOpen?: boolean;
    confirm?: () => Promise<boolean | void>;
    lastExport?: number;
    /** What storage holds under `sLastFxRates` before the reset. */
    lastFxRates?: Record<string, { rate: number; at: number }>;
    /** activeAccountId after `settings.load()` re-reads the freshly seeded storage. */
    loadedAccountId?: number;
    accountIds?: number[];
} = {}) {
    const order: string[] = [];
    const settings = {
        activeAccountId: 4,
        lastExport: opts.lastExport ?? 0,
        load: vi.fn(async () => {
            order.push("load");
            settings.activeAccountId = opts.loadedAccountId ?? -1;
        }),
        expectStorageEcho: vi.fn(),
        cancelStorageEcho: vi.fn()
    };
    const runtime = {dialogVisibility: opts.dialogOpen ?? false, resetTeleport: vi.fn(() => order.push("resetTeleport"))};
    const records = {init: vi.fn(async (_storesDB: RecordsDbData, _messages: Record<string, string>) => void order.push("init"))};
    const alertAdapter = {
        feedbackConfirm: vi.fn(opts.confirm ?? (async () => true)),
        feedbackError: vi.fn().mockResolvedValue(undefined),
        feedbackInfo: vi.fn().mockResolvedValue(undefined)
    };
    const databaseAdapter = {
        getAccountRecords: vi.fn(async (id: number) => recordsFor(id, opts.accountIds))
    };
    const storage = {
        clearStorage: vi.fn(async () => void order.push("clear")),
        getStorage: vi.fn(async () => (opts.lastFxRates === undefined ? {} : {[LAST_FX]: opts.lastFxRates})),
        installStorageLocal: vi.fn(async () => void order.push("install")),
        setStorage: vi.fn().mockResolvedValue(undefined)
    };
    const {onResetStorage} = useResetStorage({
        t: (k) => k,
        runtime,
        settings,
        records,
        alertAdapter,
        databaseAdapter: databaseAdapter as never,
        storage
    });
    return {onResetStorage, settings, runtime, records, alertAdapter, databaseAdapter, storage, order};
}

describe("useResetStorage", () => {
    it("ignores the shortcut while a dialog is open, without asking", async () => {
        const {onResetStorage, alertAdapter, storage} = setup({dialogOpen: true});

        await onResetStorage();

        expect(alertAdapter.feedbackConfirm).not.toHaveBeenCalled();
        expect(storage.clearStorage).not.toHaveBeenCalled();
    });

    it("does nothing when the user declines", async () => {
        const {onResetStorage, storage, alertAdapter} = setup({confirm: async () => false});

        await onResetStorage();

        expect(storage.clearStorage).not.toHaveBeenCalled();
        expect(alertAdapter.feedbackError).not.toHaveBeenCalled();
    });

    it("returns quietly when a confirmation is already open", async () => {
        const busy = appError(ERROR_DEFINITIONS.STORES.ALERTS.A.CODE, ERROR_CATEGORY.STORE, true);
        const {onResetStorage, storage, alertAdapter} = setup({confirm: async () => Promise.reject(busy)});

        await onResetStorage();

        expect(storage.clearStorage).not.toHaveBeenCalled();
        expect(alertAdapter.feedbackError).not.toHaveBeenCalled();
    });

    it("reports a confirmation that could not be shown, and resets nothing", async () => {
        const err = new Error("no alert sink");
        const {onResetStorage, storage, alertAdapter} = setup({confirm: async () => Promise.reject(err)});

        await onResetStorage();

        expect(storage.clearStorage).not.toHaveBeenCalled();
        expect(alertAdapter.feedbackError).toHaveBeenCalledWith("views.homeContent.resetStorage.confirmTitle", err, {});
    });

    it("resets, keeps the last-export time, adopts the first account and reloads its records", async () => {
        const {onResetStorage, settings, storage, records, databaseAdapter, alertAdapter, order} =
            setup({lastExport: 1700000000000});

        await onResetStorage();

        expect(storage.setStorage).toHaveBeenCalledWith(LAST_EXPORT, 1700000000000);
        expect(storage.setStorage).toHaveBeenCalledWith(ACTIVE, 4);
        expect(settings.activeAccountId).toBe(4);
        expect(databaseAdapter.getAccountRecords.mock.calls.map((c) => c[0])).toEqual([-1, 4]);
        expect(records.init.mock.calls[0][0]).toEqual(recordsFor(4));
        expect(order).toEqual(["clear", "install", "load", "resetTeleport", "init"]);
        expect(alertAdapter.feedbackInfo).toHaveBeenCalledWith(
            "views.homeContent.resetStorage.confirmTitle",
            "views.homeContent.resetStorage.successMessage"
        );
    });

    it("keeps the startup PIN, and writes it back before anything else", async () => {
        const {onResetStorage, storage} = setup({lastExport: 1700000000000});
        const record = {salt: "c2FsdA==", hash: "aGFzaA==", failures: 2, lockedUntil: 0};
        storage.getStorage.mockResolvedValue({[STARTUP_PIN_KEY]: record} as never);

        await onResetStorage();

        expect(storage.clearStorage).toHaveBeenCalledTimes(1);
        expect(storage.setStorage.mock.calls[0]).toEqual([STARTUP_PIN_KEY, record]);
    });

    it("does not write a last-export time that was never set", async () => {
        const {onResetStorage, storage} = setup({lastExport: 0});

        await onResetStorage();

        expect(storage.setStorage).not.toHaveBeenCalledWith(LAST_EXPORT, expect.anything());
    });

    // The remembered rates are the last stage of the FX fallback (W8): a
    // settings reset must not leave a later failed rate fetch without them.
    it("keeps the remembered FX rates across the reset", async () => {
        const saved = {EURUSD: {rate: 1.1, at: 1700000000000}};
        const {onResetStorage, storage} = setup({lastFxRates: saved});

        await onResetStorage();

        expect(storage.setStorage).toHaveBeenCalledWith(LAST_FX, saved);
    });

    it("does not write FX rates that were never remembered", async () => {
        const {onResetStorage, storage} = setup();

        await onResetStorage();

        expect(storage.setStorage).not.toHaveBeenCalledWith(LAST_FX, expect.anything());
    });

    it("keeps a still-valid account without adopting one", async () => {
        const {onResetStorage, storage, databaseAdapter, records} = setup({loadedAccountId: 9});

        await onResetStorage();

        expect(storage.setStorage).not.toHaveBeenCalledWith(ACTIVE, expect.anything());
        expect(databaseAdapter.getAccountRecords).toHaveBeenCalledTimes(1);
        expect(records.init.mock.calls[0][0]).toEqual(recordsFor(9));
    });

    it("ends on no account when none exist", async () => {
        const {onResetStorage, settings, storage, alertAdapter} = setup({accountIds: []});

        await onResetStorage();

        expect(settings.activeAccountId).toBe(-1);
        expect(storage.setStorage).not.toHaveBeenCalledWith(ACTIVE, expect.anything());
        expect(alertAdapter.feedbackInfo).toHaveBeenCalled();
    });

    it("when adopting fails to persist: reverts to no account, keeps the stores consistent, reports it", async () => {
        const {onResetStorage, settings, storage, records, alertAdapter} = setup();
        const err = new Error("quota");
        storage.setStorage.mockImplementation(async (key: string) => {
            if (key === ACTIVE) throw err;
        });

        await onResetStorage();

        expect(settings.activeAccountId).toBe(-1);
        expect(records.init.mock.calls[0][0]).toEqual(recordsFor(-1));
        expect(alertAdapter.feedbackInfo).not.toHaveBeenCalled();
        expect(alertAdapter.feedbackError).toHaveBeenCalledWith("views.homeContent.resetStorage.confirmTitle", err, {});
    });

    it("reports a failed reset", async () => {
        const {onResetStorage, storage, records, alertAdapter} = setup();
        storage.clearStorage.mockRejectedValueOnce(new Error("denied"));

        await onResetStorage();

        expect(records.init).not.toHaveBeenCalled();
        expect(alertAdapter.feedbackError).toHaveBeenCalledTimes(1);
    });
});
