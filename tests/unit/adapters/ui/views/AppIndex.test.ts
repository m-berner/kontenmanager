/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** AppIndex shows the local data at once and loads rates and market data behind it (I13). */

import {flushPromises, type VueWrapper} from "@vue/test-utils";
import {afterEach, describe, expect, it, vi} from "vitest";
import {defineComponent, h} from "vue";
import {createMemoryHistory, createRouter} from "vue-router";

vi.unmock("vuetify");

import en from "@/adapters/ui/_locales/en/gui.json";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import AppIndex from "@/adapters/ui/views/AppIndex.vue";
import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {createTestAdapters, fieldByLabel, mountWithApp, typeInto} from "@test/mount";
import {makeAccountDb} from "@test/usecases";

async function setup({service = "wstreet", initializeApp, lastExport = 0, hasAccount = true, missingHosts = [], pinAdapter, confirm = false}: {
    service?: string;
    initializeApp?: ReturnType<typeof vi.fn>;
    lastExport?: number;
    hasAccount?: boolean;
    missingHosts?: string[];
    pinAdapter?: Record<string, ReturnType<typeof vi.fn>>;
    confirm?: boolean | Error;
} = {}) {
    const fetchAdapter = {
        clearCache: vi.fn(),
        fetchExchangesData: vi.fn().mockResolvedValue([]),
        fetchIndexData: vi.fn().mockResolvedValue([{key: "dax", value: 24000}]),
        fetchMaterialData: vi.fn().mockResolvedValue([])
    };
    const loads: Array<{ signal: AbortSignal; end: () => void }> = [];
    const appAdapter = {
        initializeApp: initializeApp ?? vi.fn().mockResolvedValue({storage: "ok", db: "ok"}),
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
    const requestHostPermissions = vi.fn().mockResolvedValue(true);
    const adapters = createTestAdapters({
        appAdapter,
        fetchAdapter,
        ...(pinAdapter ? {pinAdapter} : {}),
        browserAdapter: {
            getMessage: (key: string) => key,
            missingHostPermissions: vi.fn().mockResolvedValue(missingHosts),
            requestHostPermissions
        }
    });
    vi.mocked(adapters.alertAdapter.feedbackConfirm).mockImplementation(async () => {
        if (confirm instanceof Error) throw confirm;
        return confirm;
    });
    const wrapper = await mountWithApp(AppIndex, {
        adapters,
        plugins: [router],
        beforeMount: () => {
            const settings = useSettingsStore();
            settings.activeAccountId = 1;
            settings.service = service;
            settings.lastExport = lastExport;
            settings.indexes = ["dax"];
            if (hasAccount) useRecordsStore().accounts.add(makeAccountDb({cID: 1, cCurrency: "EUR"}));
        }
    });
    return {wrapper, appAdapter, fetchAdapter, loads, alerts: adapters.alertAdapter, requestHostPermissions, router};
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

    it("does not report missing market data while the quote service is deactivated", async () => {
        const {wrapper, loads} = await setup({service: "none"});
        loads[0].end();
        await flushPromises();

        expect(wrapper.text()).not.toContain(en.views.appIndex.fetchDegraded);

        useSettingsStore().service = "wstreet";
        await flushPromises();
        loads.forEach((load) => load.end());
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

    it("fetches an index that is selected later", async () => {
        const {wrapper, fetchAdapter, loads} = await setup();
        loads[0].end();
        await flushPromises();
        useRuntimeStore().infoIndexes.set("dax", 1);

        useSettingsStore().indexes = ["dax", "dow"];
        await flushPromises();

        expect(fetchAdapter.fetchIndexData).toHaveBeenCalledTimes(1);
        expect(fetchAdapter.fetchIndexData.mock.calls[0][0]).toMatchObject({keys: ["dow"]});
        wrapper.unmount();
    });

    it("leaves the company view for an account without a depot", async () => {
        const {wrapper, router} = await setup();
        const replace = vi.spyOn(router, "replace");
        expect(useRecordsStore().isDepot).toBe(false);

        useRuntimeStore().setCurrentView("company");
        await flushPromises();

        expect(replace).toHaveBeenCalledWith("/");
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

    describe("when the start is aborted", () => {
        const abortError = Object.assign(new Error("Aborted"), {name: "AbortError"});

        it.each([
            ["in the status", () => Promise.resolve({storage: "ok", db: "aborted"})],
            ["by throwing", () => Promise.reject(abortError)]
        ])("neither shows the app nor reports an error (%s)", async (_name, start) => {
            const {wrapper, alerts, loads} = await setup({initializeApp: vi.fn().mockImplementation(start)});

            expect(wrapper.text()).not.toContain("my bookings");
            expect(wrapper.text()).not.toContain(en.views.appIndex.initFailedMessage);
            expect(alerts.feedbackError).not.toHaveBeenCalled();
            expect(loads).toHaveLength(0);
            wrapper.unmount();
        });

        it("aborts a start that is still running when the page goes away", async () => {
            const initializeApp = vi.fn(() => new Promise(() => undefined));
            const {wrapper} = await setup({initializeApp});
            const signal = (initializeApp.mock.calls[0] as unknown[])[2] as AbortSignal;
            expect(signal.aborted).toBe(false);

            wrapper.unmount();

            expect(signal.aborted).toBe(true);
        });
    });

    describe("when the start fails", () => {
        const T = en.views.appIndex;
        const button = (wrapper: VueWrapper) => wrapper.findAll("button").find((b) => b.text() === T.retry);

        it.each([
            ["reports an error", () => Promise.resolve({storage: "ok", db: "error"})],
            ["throws", () => Promise.reject(new Error("no database"))]
        ])("offers a retry when it %s, and starts on success", async (_name, failure) => {
            const initializeApp = vi.fn().mockImplementationOnce(failure)
                .mockResolvedValue({storage: "ok", db: "ok"});
            const {wrapper, loads} = await setup({initializeApp});
            expect(wrapper.text()).toContain(T.initFailedMessage);
            expect(wrapper.text()).not.toContain("my bookings");
            expect(loads).toHaveLength(0);

            await button(wrapper)!.trigger("click");
            await flushPromises();

            expect(wrapper.text()).toContain("my bookings");
            expect(wrapper.text()).not.toContain(T.initFailedMessage);
            expect(loads).toHaveLength(1);
            wrapper.unmount();
        });

        it.each([
            ["newer", ERROR_DEFINITIONS.SERVICES.DATABASE.NEWER_VERSION.CODE, T.newerDatabaseMessage],
            ["older", ERROR_DEFINITIONS.SERVICES.DATABASE.OLDER_VERSION.CODE, T.olderDatabaseMessage]
        ])("explains a %s database and offers no retry, which could not help", async (_name, code, message) => {
            const initializeApp = vi.fn().mockRejectedValue(appError(code, ERROR_CATEGORY.DATABASE, false));
            const {wrapper} = await setup({initializeApp});

            expect(wrapper.text()).toContain(message);
            expect(button(wrapper)).toBeUndefined();
            wrapper.unmount();
        });
    });

    describe("backup reminder", () => {
        const T = en.views.appIndex;
        const DAY = 86_400_000;

        it.each([
            ["none was ever made", 0, T.backupReminderNever.replace("{days}", "30")],
            ["the last one is 40 days old", Date.now() - 40 * DAY - 1000, T.backupReminderMessage.replace("{days}", "40")]
        ])("asks for a backup if %s, until dismissed", async (_name, lastExport, message) => {
            const {wrapper, alerts} = await setup({lastExport});

            expect(alerts.feedbackInfo).toHaveBeenCalledWith(T.backupReminderTitle, message, {duration: null});
            wrapper.unmount();
        });

        it.each([
            ["the last one is recent", {lastExport: Date.now() - DAY}],
            ["there is no data yet", {hasAccount: false}]
        ])("stays silent if %s", async (_name, options) => {
            const {wrapper, alerts} = await setup(options);

            expect(alerts.feedbackInfo).not.toHaveBeenCalled();
            wrapper.unmount();
        });
    });

    describe("startup PIN", () => {
        const T = en.views.appIndex;
        const L = en.components.lockScreen;
        const RECENT = {lastExport: Date.now() - 86_400_000};
        const withPin = (verify = vi.fn().mockResolvedValue({ok: true, waitMs: 0})) => ({
            status: vi.fn().mockResolvedValue({state: "set", waitMs: 0}),
            verify
        });

        it("initializes nothing until the right PIN was entered", async () => {
            const verify = vi.fn().mockResolvedValueOnce({ok: false, waitMs: 0}).mockResolvedValue({ok: true, waitMs: 0});
            const {wrapper, appAdapter, loads, alerts} = await setup({...RECENT, pinAdapter: withPin(verify)});
            expect(fieldByLabel(wrapper, L.pinLabel).exists()).toBe(true);

            await typeInto(wrapper, L.pinLabel, "1111");
            expect(appAdapter.initializeApp).not.toHaveBeenCalled();
            expect(loads).toHaveLength(0);
            expect(wrapper.text()).not.toContain("my bookings");

            await typeInto(wrapper, L.pinLabel, "0042");
            expect(verify).toHaveBeenLastCalledWith("0042");
            expect(appAdapter.initializeApp).toHaveBeenCalledTimes(1);
            expect(wrapper.text()).toContain("my bookings");
            expect(alerts.feedbackConfirm).not.toHaveBeenCalled();
            wrapper.unmount();
        });

        it("stays closed if the PIN cannot be read, and a retry leads to the lock screen", async () => {
            const pinAdapter = withPin();
            pinAdapter.status.mockRejectedValueOnce(new Error("storage"));
            const {wrapper, appAdapter} = await setup({pinAdapter});
            expect(wrapper.text()).toContain(T.initFailedMessage);

            await wrapper.findAll("button").find((b) => b.text() === T.retry)!.trigger("click");
            await flushPromises();

            expect(fieldByLabel(wrapper, L.pinLabel).exists()).toBe(true);
            expect(appAdapter.initializeApp).not.toHaveBeenCalled();
            wrapper.unmount();
        });

        it.each([[true, "createPin"], [false, undefined]])(
            "asks for a PIN if there is none (answer: %s)", async (confirm, dialog) => {
                const {wrapper, alerts} = await setup({...RECENT, confirm});

                expect(alerts.feedbackConfirm).toHaveBeenCalledWith(
                    T.pinQuestionTitle, T.pinQuestionMessage, expect.anything()
                );
                expect(useRuntimeStore().dialogName).toBe(dialog);
                wrapper.unmount();
            });

        it("gives up on the question while another confirmation is open", async () => {
            const busy = appError(ERROR_DEFINITIONS.STORES.ALERTS.A.CODE, ERROR_CATEGORY.STORE, true);
            const {wrapper, alerts} = await setup({...RECENT, confirm: busy});

            expect(alerts.feedbackConfirm).toHaveBeenCalledTimes(1);
            expect(alerts.feedbackError).not.toHaveBeenCalled();
            expect(useRuntimeStore().dialogName).not.toBe("createPin");
            expect(wrapper.text()).toContain("my bookings");
            wrapper.unmount();
        });

        it.each([
            ["a backup is due", {lastExport: 0}],
            ["there is no data yet", {...RECENT, hasAccount: false}]
        ])("does not ask if %s", async (_name, options) => {
            const {wrapper, alerts} = await setup(options);

            expect(alerts.feedbackConfirm).not.toHaveBeenCalled();
            wrapper.unmount();
        });
    });

    it.each([
        ["ecb", en.views.appIndex.fxRatesEcb],
        ["saved", en.views.appIndex.fxRatesFrom]
    ] as const)("names the date of a fallback rate (%s), and stays closed once closed", async (source, text) => {
        const {wrapper, loads} = await setup();
        useRuntimeStore().baseRatesFallback = {source, asOf: new Date(2026, 11, 18, 12).getTime()};
        loads[0].end();
        await flushPromises();
        const [before, after] = text.split("{date}");
        const banner = wrapper.find(".v-alert");
        expect(banner.text()).toContain(before);
        expect(banner.text()).toMatch(/18.*2026/);
        expect(banner.text()).toContain(after);

        await banner.find("button").trigger("click");
        // A further load hides the banner itself and would bring back one that only Vuetify had closed.
        useRuntimeStore().isExternalDataPending = true;
        await flushPromises();
        useRuntimeStore().isExternalDataPending = false;
        await flushPromises();

        expect(wrapper.text()).not.toContain(en.views.appIndex.fetchDegraded);
        wrapper.unmount();
    });

    it("asks for the sites the browser has not granted, and reloads once granted", async () => {
        const reload = vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
        const pattern = "https://www.ecb.europa.eu/*";
        const {wrapper, requestHostPermissions} = await setup({missingHosts: [pattern]});
        expect(wrapper.text()).toContain("Access to www.ecb.europa.eu has not been granted");

        await wrapper.find("#grant-host-permissions").trigger("click");
        await flushPromises();

        expect(requestHostPermissions).toHaveBeenCalledWith([pattern]);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(wrapper.find("#grant-host-permissions").exists()).toBe(false);
        reload.mockRestore();
        wrapper.unmount();
    });
});
