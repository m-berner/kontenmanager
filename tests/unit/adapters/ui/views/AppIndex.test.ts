/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** AppIndex shows the local data at once and loads rates and market data behind it (I13). */

import {flushPromises} from "@vue/test-utils";
import {afterEach, describe, expect, it, vi} from "vitest";
import {defineComponent, h} from "vue";
import {createMemoryHistory, createRouter} from "vue-router";

vi.unmock("vuetify");

import en from "@/adapters/ui/_locales/en/gui.json";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import AppIndex from "@/adapters/ui/views/AppIndex.vue";
import {createTestAdapters, mountWithApp} from "@test/mount";
import {makeAccountDb} from "@test/usecases";

async function setup({service = "wstreet"}: { service?: string } = {}) {
    const fetchAdapter = {
        clearCache: vi.fn(),
        fetchExchangesData: vi.fn().mockResolvedValue([]),
        fetchIndexData: vi.fn().mockResolvedValue([{key: "dax", value: 24000}]),
        fetchMaterialData: vi.fn().mockResolvedValue([])
    };
    const loads: Array<{ signal: AbortSignal; end: () => void }> = [];
    const appAdapter = {
        initializeApp: vi.fn().mockResolvedValue({storage: "ok", db: "ok"}),
        fetchExternalData: vi.fn((_stores: unknown, signal: AbortSignal) =>
            new Promise<void>((resolve) => loads.push({signal, end: resolve}))),
        refreshExchangeRates: vi.fn().mockResolvedValue(true),
        getStatus: () => ({storage: "ok", db: "ok", fetch: {exchanges: false, indexes: true, materials: true}})
    };
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{path: "/", component: defineComponent({render: () => h("p", "my bookings")})}]
    });
    await router.push("/");
    const wrapper = await mountWithApp(AppIndex, {
        adapters: createTestAdapters({
            appAdapter,
            fetchAdapter,
            browserAdapter: {
                getMessage: (key: string) => key,
                missingHostPermissions: vi.fn().mockResolvedValue([]),
                requestHostPermissions: vi.fn()
            }
        }),
        plugins: [router],
        beforeMount: () => {
            const settings = useSettingsStore();
            settings.activeAccountId = 1;
            settings.service = service;
            settings.indexes = ["dax"];
            useRecordsStore().accounts.add(makeAccountDb({cID: 1, cCurrency: "EUR"}));
        }
    });
    return {wrapper, appAdapter, fetchAdapter, loads};
}

describe("AppIndex", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("shows the app while the network has not answered, and warns only once the load has ended", async () => {
        const {wrapper, loads} = await setup();
        expect(loads).toHaveLength(1);
        expect(wrapper.text()).toContain("my bookings");
        expect(wrapper.text()).not.toContain(en.views.appIndex.fetchDegraded);

        loads[0].end();
        await flushPromises();
        expect(wrapper.text()).toContain(en.views.appIndex.fetchDegraded);
        wrapper.unmount();
    });

    it("fetches the market data the start left out once a provider is chosen", async () => {
        const {wrapper, appAdapter, fetchAdapter, loads} = await setup({service: "none"});
        loads[0].end();
        await flushPromises();
        expect(fetchAdapter.fetchIndexData).not.toHaveBeenCalled();

        useSettingsStore().service = "wstreet";
        await flushPromises();

        expect(appAdapter.refreshExchangeRates).toHaveBeenCalledTimes(1);
        expect(useRuntimeStore().infoIndexes.get("dax")).toBe(24000);
        wrapper.unmount();
    });

    it("starts the load over when the currency changes meanwhile, and later refreshes only the rates", async () => {
        const {wrapper, appAdapter, loads} = await setup();
        const accounts = useRecordsStore().accounts;

        accounts.update(makeAccountDb({cID: 1, cCurrency: "USD"}));
        await flushPromises();
        expect(loads.map((load) => load.signal.aborted)).toEqual([true, false]);
        expect(appAdapter.refreshExchangeRates).not.toHaveBeenCalled();

        loads[1].end();
        await flushPromises();
        accounts.update(makeAccountDb({cID: 1, cCurrency: "EUR"}));
        await flushPromises();
        expect(appAdapter.refreshExchangeRates).toHaveBeenCalledTimes(1);
        expect(loads).toHaveLength(2);
        wrapper.unmount();
    });
});
