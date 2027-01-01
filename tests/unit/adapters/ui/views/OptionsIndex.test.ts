/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The options page: every tab shows its own control, and a choice there is stored. */

import {flushPromises, type VueWrapper} from "@vue/test-utils";
import {getActivePinia} from "pinia";
import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import de from "@/adapters/ui/_locales/de/gui.json";
import en from "@/adapters/ui/_locales/en/gui.json";
import vuetifyPlugin from "@/adapters/ui/plugins/vuetify";
import {attachStoreDeps} from "@/adapters/ui/stores/deps";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import OptionsIndex from "@/adapters/ui/views/OptionsIndex.vue";
import {BROWSER_STORAGE, createThemes, CURRENCIES, FETCH} from "@/domain/constants";
import {createTestAdapters, mountWithApp} from "@test/mount";

const O = en.views.optionsIndex;
const setStorage = vi.fn();
let wrapper: VueWrapper;
let alerts: ReturnType<typeof createTestAdapters>["alertAdapter"];

async function openTab(title: string) {
    setStorage.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("__BUILD_INFO__", {time: "2026-06-15T12:30:00.000Z", commit: "a70349e", modified: false});
    const adapters = createTestAdapters({
        browserAdapter: {
            getMessage: (key: string) => key,
            getUserLocale: () => "en-US",
            manifest: () => ({version: "2026.1"})
        }
    });
    alerts = adapters.alertAdapter;
    wrapper = await mountWithApp(OptionsIndex, {
        adapters,
        beforeMount: () => {
            attachStoreDeps(getActivePinia()!, {
                storageAdapter: () => ({
                    clearStorage: vi.fn(),
                    getStorage: vi.fn().mockResolvedValue({}),
                    setStorage,
                    addStorageChangedListener: vi.fn(() => vi.fn()),
                    installStorageLocal: vi.fn()
                }),
                alertAdapter: alerts
            });
        }
    });
    await wrapper.findAll(".v-tab").find((tab) => tab.text() === title)!.trigger("click");
    await flushPromises();
    return useSettingsStore();
}

const page = () => wrapper.find(".v-window-item--active");
const radios = () => page().findAll<HTMLInputElement>("input[type=radio]");
const labels = () => page().findAll(".v-radio label").map((label) => label.text());
const checked = () => radios().filter((radio) => radio.element.checked).map((radio) => radio.element.value);
const pick = async (value: string) => {
    await radios().find((radio) => radio.element.value === value)!.setValue(true);
    await flushPromises();
};

afterEach(() => {
    wrapper?.unmount();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
});

describe("OptionsIndex", () => {
    it.each([
        [O.tabs.th, "ThemeSelector", undefined],
        [O.tabs.srv, "ServiceSelector", undefined],
        [O.tabs.db, "CurrencySelector", undefined],
        [O.tabs.mp, "DynamicList", "markets"],
        [O.tabs.ind, "CheckboxGrid", "indexes"],
        [O.tabs.mat, "CheckboxGrid", "materials"],
        [O.tabs.ex, "DynamicList", "exchanges"],
        [O.tabs.pin, "StartupPinSettings", undefined],
        [O.tabs.diag, "DebugLogsToggle", undefined]
    ])("shows under %s the %s (%s)", async (title, name, type) => {
        await openTab(title);

        const control = wrapper.findAllComponents({name}).find((c) => page().element.contains(c.element));
        expect(control).toBeDefined();
        if (type) expect(String(control!.props("type")).toLowerCase()).toContain(type);
    });

    it("stores the chosen quote provider, each shown by its name", async () => {
        const settings = await openTab(O.tabs.srv);
        const providers = Object.entries(FETCH.PROVIDERS as Record<string, { NAME: string }>);
        expect(radios().map((radio) => radio.element.value)).toEqual(providers.map(([key]) => key));
        expect(labels()).toEqual(providers.map(([key, {NAME}]) => (key === "none" ? O.serviceNames.disabled : NAME)));
        expect(checked()).toEqual([settings.service]);

        await pick("none");

        expect(settings.service).toBe("none");
        expect(setStorage.mock.calls).toEqual([[BROWSER_STORAGE.SERVICE.key, "none"]]);
    });

    // In English the translation equals the provider's own name, so only German tells them apart.
    it("translates the name for no provider", async () => {
        await openTab(O.tabs.srv);
        wrapper.vm.$i18n.locale = "de-DE";
        await flushPromises();

        expect(de.views.optionsIndex.serviceNames.disabled).not.toBe(O.serviceNames.disabled);
        expect(labels()).toContain(de.views.optionsIndex.serviceNames.disabled);
        expect(labels()).not.toContain(O.serviceNames.disabled);
    });

    it("stores the chosen default currency", async () => {
        const settings = await openTab(O.tabs.db);
        expect(labels()).toEqual([...CURRENCIES.SUPPORTED]);

        await pick("USD");

        expect(settings.currency).toBe("USD");
        expect(setStorage.mock.calls).toEqual([[BROWSER_STORAGE.CURRENCY.key, "USD"]]);
    });

    it("stores the chosen theme", async () => {
        const settings = await openTab(O.tabs.th);

        await pick("light");

        expect(settings.skin).toBe("light");
        expect(setStorage.mock.calls).toEqual([[BROWSER_STORAGE.SKIN.key, "light"]]);
    });

    it("has a name for every theme of the app", () => {
        const names = createThemes((key) => key);
        const {light, dark, ...own} = vuetifyPlugin.theme.themes.value;
        expect(Object.keys({light, dark, ...own}).filter((theme) => !names[theme])).toEqual([]);
        expect(Object.keys(own).length).toBeGreaterThan(0);
    });

    it("switches debug logging on and off", async () => {
        const settings = await openTab(O.tabs.diag);
        const toggle = page().find("input[type=checkbox]");

        await toggle.setValue(true);
        await flushPromises();
        expect(settings.debugLogs).toBe(true);
        await toggle.setValue(false);
        await flushPromises();

        expect(settings.debugLogs).toBe(false);
        expect(setStorage.mock.calls).toEqual([
            [BROWSER_STORAGE.DEBUG_LOGS.key, true], [BROWSER_STORAGE.DEBUG_LOGS.key, false]
        ]);
    });

    it("goes back to the old choice and says why when it cannot be stored", async () => {
        const settings = await openTab(O.tabs.db);
        const before = settings.currency;
        setStorage.mockRejectedValue(new Error("quota exceeded"));

        await pick("USD");

        expect(before).not.toBe("USD");
        expect(settings.currency).toBe(before);
        expect(checked()).toEqual([before]);
        expect(alerts.feedbackError).toHaveBeenCalledTimes(1);
    });
});
