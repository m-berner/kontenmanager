/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** Deleting the active account from its dialog, and taking it back with the undo it offers. */

import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {INDEXED_DB} from "@/domain/constants";
import type {RecordsDbData} from "@/domain/types";
import en from "@/adapters/ui/_locales/en/gui.json";
import DeleteAccountConfirmation from "@/adapters/ui/components/dialogs/DeleteAccountConfirmation.vue";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {useUndoStore} from "@/adapters/ui/stores/undo";
import {createTestAdapters, mountWithApp} from "@test/mount";
import {makeAccountDb, makeBookingDb, makeBookingTypeDb} from "@test/usecases";

const M = en.components.dialogs.deleteAccountConfirmation.messages;
const NO_ACCOUNT = en.views.headerBar.messages.noAccount;

const first = makeAccountDb({cID: 1, cIban: "ONE"});
const second = makeAccountDb({cID: 2, cIban: "TWO"});
const dataOf = (id: number): RecordsDbData => ({
    accountsDB: [first, second],
    bookingsDB: [makeBookingDb({cID: id * 100, cAccountNumberID: id, cBookingTypeID: id * 10})],
    bookingTypesDB: [makeBookingTypeDb({cID: id * 10, cAccountNumberID: id})],
    stocksDB: []
});

async function setup(activeId: number, options: { connected?: boolean } = {}) {
    const deleteAccountRecords = vi.fn().mockResolvedValue(undefined);
    const atomicImport = vi.fn().mockResolvedValue(undefined);
    const adapters = createTestAdapters({
        databaseAdapter: {
            isConnected: () => options.connected ?? true,
            getAccountRecords: vi.fn(async (id: number) => dataOf(id)),
            deleteAccountRecords,
            atomicImport
        }
    });
    const wrapper = await mountWithApp(DeleteAccountConfirmation, {
        adapters,
        beforeMount: () => {
            useSettingsStore().activeAccountId = activeId;
            useRecordsStore().accounts.add(first);
            useRecordsStore().accounts.add(second);
        }
    });
    const ok = () => (wrapper.vm as unknown as { onClickOk: () => Promise<void> }).onClickOk();
    return {wrapper, adapters, deleteAccountRecords, atomicImport, ok};
}

afterEach(() => {
    useUndoStore().dismiss();
    document.body.innerHTML = "";
});

describe("DeleteAccountConfirmation", () => {
    it("deletes the active account, goes on to the other one and offers an undo", async () => {
        const {wrapper, deleteAccountRecords, ok} = await setup(1);
        expect(wrapper.text()).toContain(M.confirm);

        await ok();

        expect(deleteAccountRecords.mock.calls).toEqual([[1]]);
        expect(useSettingsStore().activeAccountId).toBe(2);
        expect(useRecordsStore().bookings.items.map((booking) => booking.cID)).toEqual([200]);
        expect(useUndoStore().current?.message).toBe(M.success);
        wrapper.unmount();
    });

    it("puts back only the deleted account, with its bookings, on undo", async () => {
        const {wrapper, atomicImport, ok} = await setup(1);
        await ok();
        // The dialog closes before the user can click Undo.
        wrapper.unmount();
        useRecordsStore().accounts.items = [second];

        await useUndoStore().take()!();

        const written = JSON.stringify(atomicImport.mock.calls[0]);
        expect(written).toContain("\"ONE\"");
        expect(written).not.toContain("\"TWO\"");
        expect(written).toContain("\"cID\":100");
        expect(useSettingsStore().activeAccountId).toBe(1);
    });

    // Accounts can exist while none, or a deleted one, is selected.
    it.each([[INDEXED_DB.INVALID_ID], [99]])("deletes nothing when the active account is %i", async (activeId) => {
        const {wrapper, adapters, deleteAccountRecords, ok} = await setup(activeId);
        expect(wrapper.text()).toContain(NO_ACCOUNT);
        expect(wrapper.text()).not.toContain(M.confirm);

        await ok();

        expect(deleteAccountRecords).not.toHaveBeenCalled();
        expect(adapters.alertAdapter.feedbackInfo).toHaveBeenCalledWith(expect.any(String), NO_ACCOUNT);
        expect(useUndoStore().current).toBeNull();
        wrapper.unmount();
    });

    it("deletes nothing without a database connection", async () => {
        const {wrapper, deleteAccountRecords, ok} = await setup(1, {connected: false});

        await ok();

        expect(deleteAccountRecords).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("offers no undo when deleting failed", async () => {
        const {wrapper, adapters, deleteAccountRecords, ok} = await setup(1);
        deleteAccountRecords.mockRejectedValue(new Error("tx aborted"));

        await ok();

        expect(adapters.alertAdapter.feedbackError).toHaveBeenCalledTimes(1);
        expect(useUndoStore().current).toBeNull();
        expect(useSettingsStore().activeAccountId).toBe(1);
        wrapper.unmount();
    });
});
