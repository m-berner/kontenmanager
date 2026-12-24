/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The market figures in the info bar: nothing may look like a value that was never loaded. */

import {flushPromises, type VueWrapper} from "@vue/test-utils";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {SETTINGS} from "@/domain/constants";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import InfoBar from "@/adapters/ui/views/InfoBar.vue";
import {mountWithApp} from "@test/mount";

describe("InfoBar", () => {
    let wrapper: VueWrapper;

    const items = () => wrapper.findAll(".v-list-item").map((item) => [
        item.find(".v-list-item-title").text(),
        item.find(".v-list-item-subtitle").text()
    ]);

    beforeEach(async () => {
        wrapper = await mountWithApp(InfoBar, {
            inLayout: true,
            beforeMount: () => {
                const settings = useSettingsStore();
                settings.exchanges = ["EURUSD"];
                settings.indexes = ["dax"];
                settings.materials = ["au"];
            }
        });
    });

    afterEach(() => {
        wrapper.unmount();
        document.body.innerHTML = "";
    });

    it("shows only the names until figures are loaded", () => {
        expect(items()).toEqual([["EURUSD", ""], ["DAX", ""], [expect.any(String), ""]]);
    });

    it("shows the figures, a material in dollars and in the account's currency", async () => {
        const runtime = useRuntimeStore();
        runtime.curUsd = 2;
        runtime.infoExchanges = new Map([["EURUSD", 1.0834]]);
        runtime.infoIndexes = new Map([["dax", 24123.4]]);
        runtime.infoMaterials = new Map([[SETTINGS.MATERIALS.au, 4000]]);
        await flushPromises();

        expect(items().map(([, figure]) => figure)).toEqual(["1.083", "24,123", "$4,000.00 / $2,000.00"]);
    });

    it("shows the dollar figure, not infinity, for an unusable exchange rate", async () => {
        const runtime = useRuntimeStore();
        runtime.curUsd = 0;
        runtime.infoMaterials = new Map([[SETTINGS.MATERIALS.au, 4000]]);
        await flushPromises();

        expect(items()[2][1]).toBe("$4,000.00 / $4,000.00");
    });

    it("leaves out stored names the app does not know", async () => {
        const settings = useSettingsStore();
        settings.indexes = ["dax", "gone"];
        settings.materials = ["gone"];
        await flushPromises();

        expect(items().map(([name]) => name)).toEqual(["EURUSD", "DAX"]);
    });
});
