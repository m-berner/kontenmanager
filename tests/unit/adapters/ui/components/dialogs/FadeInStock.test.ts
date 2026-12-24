/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** Showing a hidden company again. */

import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {VSelect} from "vuetify/components";

import en from "@/adapters/ui/_locales/en/gui.json";
import FadeInStock from "@/adapters/ui/components/dialogs/FadeInStock.vue";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {createTestAdapters, mountWithApp, pickInSelect} from "@test/mount";
import {createRepositoriesPortMock, makeStockDb} from "@test/usecases";

const refreshOnlineData = vi.hoisted(() => vi.fn());
vi.mock("@/adapters/ui/composables/useOnlineStockData", () => ({
    useOnlineStockData: () => ({refreshOnlineData})
}));

const L = en.components.dialogs.fadeInStock;

async function setup() {
    const save = vi.fn().mockResolvedValue(1);
    const adapters = createTestAdapters({repositories: createRepositoriesPortMock({stocks: {save}})});
    const wrapper = await mountWithApp(FadeInStock, {
        adapters,
        beforeMount: () => {
            const {stocks} = useRecordsStore();
            stocks.add(makeStockDb({cID: 1, cCompany: "Zeta", cISIN: "A", cSymbol: "Z", cFadeOut: 1}));
            stocks.add(makeStockDb({cID: 2, cCompany: "Alpha", cISIN: "B", cSymbol: "A", cFadeOut: 1}));
            stocks.add(makeStockDb({cID: 3, cCompany: "Shown", cISIN: "C", cSymbol: "S"}));
        }
    });
    const items = () => wrapper.findComponent(VSelect).props("items") as Array<{ cID: number; cCompany: string }>;
    const ok = () => (wrapper.vm as unknown as { onClickOk: () => Promise<void> }).onClickOk();
    const hidden = () => useRecordsStore().stocks.passive.map((stock) => stock.cID).sort();
    return {wrapper, save, alerts: adapters.alertAdapter, items, ok, hidden};
}

afterEach(() => {
    document.body.innerHTML = "";
    refreshOnlineData.mockReset();
});

describe("FadeInStock", () => {
    it("offers only the hidden companies, alphabetically", async () => {
        const {wrapper, items} = await setup();
        expect(items().map((item) => item.cCompany)).toEqual(["Alpha", "Zeta"]);
        wrapper.unmount();
    });

    it("saves the chosen company as shown", async () => {
        const {wrapper, save, items, ok, hidden} = await setup();
        await pickInSelect(wrapper, L.selectLabel, items()[0]);

        await ok();

        expect(save.mock.calls[0][0]).toMatchObject({cID: 2, cCompany: "Alpha", cFadeOut: 0});
        expect(hidden()).toEqual([1]);
        // The table loads only the rows it shows; the company may land on another page.
        expect(refreshOnlineData).toHaveBeenCalledTimes(1);
        expect(refreshOnlineData.mock.calls[0][1]).toEqual({stockIds: [2]});
        expect(useRuntimeStore().isDownloading).toBe(false);
        wrapper.unmount();
    });

    // The select holds the store's own record, so changing it in place would show the company anyway.
    it("leaves the company hidden when saving fails", async () => {
        const {wrapper, save, alerts, items, ok, hidden} = await setup();
        save.mockRejectedValue(new Error("tx aborted"));
        await pickInSelect(wrapper, L.selectLabel, items()[0]);

        await ok();

        expect(hidden()).toEqual([1, 2]);
        expect(refreshOnlineData).not.toHaveBeenCalled();
        expect(alerts.feedbackError).toHaveBeenCalledTimes(1);
        wrapper.unmount();
    });

    it("asks for a company when none is chosen", async () => {
        const {wrapper, save, alerts, ok} = await setup();

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(alerts.feedbackInfo).toHaveBeenCalledWith(L.title, "xx_db_no_selected");
        wrapper.unmount();
    });
});
