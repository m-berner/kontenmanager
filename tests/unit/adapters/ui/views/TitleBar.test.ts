/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * TitleBar's wiring only: the switching and probing logic is tested in
 * useAccountSwitch.test.ts and useConnectionStatus.test.ts.
 */

import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {flushPromises} from "@vue/test-utils";

import {BROWSER_STORAGE} from "@/domain/constants";
import en from "@/adapters/ui/_locales/en/gui.json";
import TitleBar from "@/adapters/ui/views/TitleBar.vue";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {createTestAdapters, mountWithApp, pickInSelect} from "@test/mount";
import {makeAccountDb} from "@test/usecases";

const emptyRecords = {accountsDB: [], bookingsDB: [], bookingTypesDB: [], stocksDB: []};

async function setup() {
    const setStorage = vi.fn().mockResolvedValue(undefined);
    const getAccountRecords = vi.fn().mockResolvedValue(emptyRecords);
    const fetchIsOk = vi.fn().mockResolvedValue(true);
    const base = createTestAdapters();
    const adapters = createTestAdapters({
        databaseAdapter: {...base.databaseAdapter, getAccountRecords},
        storageAdapter: () => ({setStorage, getStorage: vi.fn()}),
        fetchAdapter: {fetchIsOk}
    });
    const wrapper = await mountWithApp(TitleBar, {
        adapters,
        inLayout: true,
        beforeMount: () => {
            useSettingsStore().activeAccountId = 1;
            const records = useRecordsStore();
            records.accounts.add(makeAccountDb({cID: 1, cIban: "DE02120300000000202051"}));
            records.accounts.add(makeAccountDb({cID: 2, cIban: "DE89370400440532013000"}));
        }
    });
    return {wrapper, setStorage, getAccountRecords, fetchIsOk};
}

describe("TitleBar (mounted)", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("probes connectivity on mount and shows the result", async () => {
        const {wrapper, fetchIsOk} = await setup();

        expect(fetchIsOk).toHaveBeenCalledTimes(1);
        expect(wrapper.find(`[aria-label="${en.views.titleBar.connection.online}"]`).exists()).toBe(true);
        wrapper.unmount();
    });

    it("switches the account through the select", async () => {
        const {wrapper, setStorage, getAccountRecords} = await setup();

        await pickInSelect(wrapper, en.views.titleBar.selectAccountLabel, 2);
        await flushPromises();

        expect(getAccountRecords).toHaveBeenCalledWith(2);
        expect(setStorage).toHaveBeenCalledWith(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, 2);
        expect(useSettingsStore().activeAccountId).toBe(2);
        wrapper.unmount();
    });

    it("shows the depot value in the company view only, and not while quotes load", async () => {
        const {wrapper} = await setup();
        const runtime = useRuntimeStore();
        const depot = () => wrapper.text().includes(en.views.titleBar.depotSumLabel);
        expect(depot()).toBe(false);
        expect(wrapper.text()).toContain(en.views.titleBar.bookingsSumLabel);

        runtime.setCurrentView("company");
        await vi.waitFor(() => expect(depot()).toBe(true));
        expect(wrapper.text()).not.toContain(en.views.titleBar.bookingsSumLabel);

        runtime.beginDownload();
        await flushPromises();
        expect(depot()).toBe(false);

        runtime.endDownload();
        await vi.waitFor(() => expect(depot()).toBe(true));
        wrapper.unmount();
    });
});
