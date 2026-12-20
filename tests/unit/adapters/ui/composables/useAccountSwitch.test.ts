/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, describe, expect, it, vi} from "vitest";
import {type EffectScope, effectScope, nextTick, reactive} from "vue";

import {BROWSER_STORAGE} from "@/domain/constants";
import type {RecordsDbData} from "@/domain/types";
import {accountSwitcherLabel, useAccountSwitch} from "@/adapters/ui/composables/useAccountSwitch";

const KEY = BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key;

/** A recognisable stand-in for one account's records. */
const dataOf = (accountId: number) => ({accountId}) as unknown as RecordsDbData;

function deferred<T>() {
    let resolve!: (_v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return {promise, resolve};
}

let scope: EffectScope | undefined;

function setup(startAccountId = 1) {
    const settings = reactive({
        activeAccountId: startAccountId,
        expectStorageEcho: vi.fn(),
        cancelStorageEcho: vi.fn()
    });
    const records = {init: vi.fn().mockResolvedValue(undefined)};
    const getAccountRecords = vi.fn(async (id: number) => dataOf(id));
    const setStorage = vi.fn().mockResolvedValue(undefined);
    const feedbackError = vi.fn().mockResolvedValue(undefined);
    scope = effectScope();
    const {onAccountSelected} = scope.run(() => useAccountSwitch({
        t: (k) => k,
        settings,
        records,
        getAccountRecords,
        setStorage,
        feedbackError
    }))!;
    /** What the v-select does: write the new id, then call the handler. */
    const select = (id: number) => {
        settings.activeAccountId = id;
        return onAccountSelected();
    };
    return {settings, records, getAccountRecords, setStorage, feedbackError, select};
}

afterEach(() => {
    scope?.stop();
    scope = undefined;
});

describe("useAccountSwitch", () => {
    it("loads the selected account's records and persists the choice, announcing the echo", async () => {
        const {settings, records, setStorage, feedbackError, select} = setup(1);

        await select(2);

        expect(records.init).toHaveBeenCalledTimes(1);
        expect(records.init.mock.calls[0][0]).toEqual(dataOf(2));
        expect(settings.expectStorageEcho).toHaveBeenCalledWith(KEY, 2);
        expect(setStorage).toHaveBeenCalledWith(KEY, 2);
        expect(settings.activeAccountId).toBe(2);
        expect(feedbackError).not.toHaveBeenCalled();
    });

    it("does not announce an echo when re-selecting the confirmed account", async () => {
        const {settings, setStorage, select} = setup(1);

        await select(1);

        expect(settings.expectStorageEcho).not.toHaveBeenCalled();
        expect(setStorage).toHaveBeenCalledWith(KEY, 1);
    });

    it("reverts the account and its records when persisting fails", async () => {
        const {settings, records, setStorage, feedbackError, select} = setup(1);
        const err = new Error("storage full");
        setStorage.mockRejectedValueOnce(err);

        await select(2);

        expect(settings.cancelStorageEcho).toHaveBeenCalledWith(KEY, 2);
        expect(settings.activeAccountId).toBe(1);
        // First the new account's records, then the old account's back.
        expect(records.init.mock.calls.map((c) => c[0])).toEqual([dataOf(2), dataOf(1)]);
        expect(feedbackError).toHaveBeenCalledWith("views.titleBar.updateErrorTitle", err, {});
    });

    it("reverts to an account another writer made active, not the one at setup", async () => {
        const {settings, records, setStorage, select} = setup(1);
        // E.g. the options page or an import changed it while the title bar stayed mounted.
        settings.activeAccountId = 3;
        await nextTick();
        setStorage.mockRejectedValueOnce(new Error("boom"));

        await select(2);

        expect(settings.activeAccountId).toBe(3);
        expect(records.init.mock.calls.at(-1)?.[0]).toEqual(dataOf(3));
    });

    it("still reports the error when restoring the old records fails too", async () => {
        const {getAccountRecords, setStorage, feedbackError, select} = setup(1);
        setStorage.mockRejectedValueOnce(new Error("persist"));
        getAccountRecords.mockImplementation(async (id: number) => {
            if (id === 1) throw new Error("revert");
            return dataOf(id);
        });

        await select(2);

        expect(feedbackError).toHaveBeenCalledTimes(1);
    });

    it("ignores a superseded selection that resolves late", async () => {
        const {records, getAccountRecords, setStorage, select} = setup(1);
        const slow = deferred<RecordsDbData>();
        getAccountRecords.mockImplementationOnce(() => slow.promise);

        const first = select(2);
        await select(3);
        slow.resolve(dataOf(2));
        await first;

        expect(records.init.mock.calls.map((c) => c[0])).toEqual([dataOf(3)]);
        expect(setStorage).toHaveBeenCalledTimes(1);
        expect(setStorage).toHaveBeenCalledWith(KEY, 3);
    });

    it("does not revert over a newer selection when a superseded one fails", async () => {
        const {settings, getAccountRecords, feedbackError, select} = setup(1);
        const slow = deferred<RecordsDbData>();
        getAccountRecords.mockImplementationOnce(() => slow.promise.then(() => {
            throw new Error("late failure");
        }));

        const first = select(2);
        await select(3);
        slow.resolve(dataOf(2));
        await first;

        expect(settings.activeAccountId).toBe(3);
        expect(feedbackError).toHaveBeenCalledTimes(1);
    });
});

describe("accountSwitcherLabel", () => {
    it.each([
        [{cID: 7, cIban: "DE02 1203 0000 0000 2020 51", cSwift: "BYLADEM1001"}, "DE02 1203 0000 0000 2020 51"],
        [{cID: 7, cIban: "  ", cSwift: "BYLADEM1001"}, "BYLADEM1001"],
        [{cID: 7, cIban: "", cSwift: ""}, "#7"]
    ])("labels %o as %s", (account, label) => {
        expect(accountSwitcherLabel(account)).toBe(label);
    });
});
