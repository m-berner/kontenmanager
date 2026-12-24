/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The options page's checkboxes and lists: what a click stores, and what stays when storing fails. */

import {flushPromises, type VueWrapper} from "@vue/test-utils";
import {getActivePinia} from "pinia";
import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {BROWSER_STORAGE, COMPONENTS, SETTINGS} from "@/domain/constants";
import en from "@/adapters/ui/_locales/en/gui.json";
import CheckboxGrid from "@/adapters/ui/components/CheckboxGrid.vue";
import DynamicList from "@/adapters/ui/components/DynamicList.vue";
import {attachStoreDeps} from "@/adapters/ui/stores/deps";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {createTestAdapters, mountWithApp, typeInto} from "@test/mount";

const GRID = COMPONENTS.CHECKBOX_GRID.TYPES;
const LIST = COMPONENTS.DYNAMIC_LIST.TYPES;
const O = en.views.optionsIndex;
const L = en.components.dynamicList;

const setStorage = vi.fn();
let wrapper: VueWrapper;

async function setup(component: typeof CheckboxGrid | typeof DynamicList, type: string, overrides = {}) {
    setStorage.mockReset().mockResolvedValue(undefined);
    const adapters = createTestAdapters(overrides);
    wrapper = await mountWithApp(component, {
        adapters,
        props: {type},
        beforeMount: () => {
            attachStoreDeps(getActivePinia()!, {
                storageAdapter: () => ({
                    clearStorage: vi.fn(),
                    getStorage: vi.fn().mockResolvedValue({}),
                    setStorage,
                    addStorageChangedListener: vi.fn(() => vi.fn()),
                    installStorageLocal: vi.fn()
                }),
                alertAdapter: adapters.alertAdapter
            });
        }
    });
    return {settings: useSettingsStore(), alerts: adapters.alertAdapter};
}

afterEach(() => {
    wrapper.unmount();
    document.body.innerHTML = "";
});

describe("CheckboxGrid", () => {
    const boxes = () => wrapper.findAllComponents({name: "VCheckbox"});
    const box = (value: string) => boxes().find((c) => c.props("value") === value)!.find("input");
    const checked = () => boxes().filter((c) => c.find("input").element.checked).map((c) => c.props("value"));

    it("shows every index once, with the stored ones checked", async () => {
        await setup(CheckboxGrid, GRID.INDEXES);

        expect(boxes().map((c) => c.props("value"))).toEqual(Object.keys(SETTINGS.INDEXES));
        expect(boxes().map((c) => c.props("label"))).toEqual(Object.values(SETTINGS.INDEXES));
        expect(checked()).toEqual(["dax", "dow"]);
    });

    it("shows the settings that arrive after it was mounted", async () => {
        const {settings} = await setup(CheckboxGrid, GRID.INDEXES);
        settings.indexes = ["smi"];
        await flushPromises();
        expect(checked()).toEqual(["smi"]);
    });

    it("stores a click under its own setting only", async () => {
        const {settings} = await setup(CheckboxGrid, GRID.MATERIALS);
        await box("ag").setValue(true);
        await flushPromises();

        expect(setStorage.mock.calls).toEqual([[BROWSER_STORAGE.MATERIALS.key, ["au", "brent", "ag"]]]);
        expect(settings.indexes).toEqual(["dax", "dow"]);

        await box("au").setValue(false);
        await flushPromises();
        expect(settings.materials).toEqual(["brent", "ag"]);
    });

    it("takes the check back and says why when it cannot be stored", async () => {
        const {alerts} = await setup(CheckboxGrid, GRID.INDEXES);
        setStorage.mockRejectedValue(new Error("quota exceeded"));

        await box("smi").setValue(true);
        await flushPromises();

        expect(checked()).toEqual(["dax", "dow"]);
        expect(wrapper.text()).toContain("quota exceeded");
        // Said once, next to the box, not in an overlay as well.
        expect(alerts.feedbackError).not.toHaveBeenCalled();
    });

    it("offers nothing for an unknown type", async () => {
        await setup(CheckboxGrid, "unknown");
        expect(boxes()).toHaveLength(0);
    });
});

describe("DynamicList", () => {
    const entries = () => wrapper.findAll(".v-list-item-title").map((title) => title.text());
    const button = (label: string) => wrapper.find<HTMLButtonElement>(`button[aria-label="${label}"]`);
    const add = async (label: string, text: string) => {
        await typeInto(wrapper, label, text);
        await button(L.add).trigger("click");
        await flushPromises();
    };

    it("adds and removes a market", async () => {
        const {settings} = await setup(DynamicList, LIST.MARKETS);
        expect(entries()).toEqual(["Frankfurt", "XETRA"]);

        await add(O.markets.label, " Tradegate ");
        expect(setStorage).toHaveBeenCalledWith(BROWSER_STORAGE.MARKETS.key, ["Frankfurt", "XETRA", "Tradegate"]);
        expect(entries()).toEqual(["Frankfurt", "XETRA", "Tradegate"]);

        await button("Remove XETRA").trigger("click");
        await flushPromises();
        expect(settings.markets).toEqual(["Frankfurt", "Tradegate"]);
    });

    it("stores a currency pair, in capitals, once it has a rate", async () => {
        const fetchExchangesData = vi.fn().mockResolvedValue([{key: "EURCHF", value: 0.95}]);
        const {settings} = await setup(DynamicList, LIST.EXCHANGES, {fetchAdapter: {fetchExchangesData}});
        settings.exchanges = [];
        await flushPromises();
        expect(entries()).toEqual([L.emptyState]);

        await add(O.exchanges.label, "eurchf");

        expect(fetchExchangesData).toHaveBeenCalledWith(["EURCHF"]);
        expect(settings.exchanges).toEqual(["EURCHF"]);
        expect(settings.markets).toEqual(["Frankfurt", "XETRA"]);
    });

    it("cannot add an empty entry, also after the field was cleared", async () => {
        await setup(DynamicList, LIST.MARKETS);
        expect(button(L.add).element.disabled).toBe(true);

        await typeInto(wrapper, O.markets.label, "  ");
        expect(button(L.add).element.disabled).toBe(true);

        // Vuetify's clear button sets null, not "".
        wrapper.findComponent({name: "VTextField"}).vm.$emit("update:modelValue", null);
        await flushPromises();
        expect(button(L.add).element.disabled).toBe(true);
    });

    it("keeps the entry and reports when removing cannot be stored", async () => {
        const {alerts} = await setup(DynamicList, LIST.MARKETS);
        setStorage.mockRejectedValue(new Error("quota exceeded"));

        await button("Remove XETRA").trigger("click");
        await flushPromises();

        expect(entries()).toEqual(["Frankfurt", "XETRA"]);
        expect(alerts.feedbackError).toHaveBeenCalledTimes(1);
    });
});
