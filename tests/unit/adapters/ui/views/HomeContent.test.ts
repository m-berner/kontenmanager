/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** HomeContent's filter fields, mounted with real Vuetify, and how they work with the search. */

import {flushPromises, type VueWrapper} from "@vue/test-utils";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import en from "@/adapters/ui/_locales/en/gui.json";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import HomeContent from "@/adapters/ui/views/HomeContent.vue";
import {createTestAdapters, mountWithApp, pickInSelect, typeInto} from "@test/mount";
import {makeBookingDb, makeBookingTypeDb} from "@test/usecases";

const L = en.views.homeContent;
const RENT = 1;
const SALARY = 2;

describe("HomeContent filter", () => {
    let wrapper: VueWrapper;

    const shown = () => wrapper.findAll("tr.table-row").map((row) => row.findAll("td")[7].text());

    beforeEach(async () => {
        wrapper = await mountWithApp(HomeContent, {
            adapters: createTestAdapters({
                storageAdapter: () => ({
                    clearStorage: vi.fn(), getStorage: vi.fn(), installStorageLocal: vi.fn(), setStorage: vi.fn()
                })
            }),
            beforeMount: () => {
                const records = useRecordsStore();
                records.bookingTypes.items = [
                    makeBookingTypeDb({cID: RENT, cName: "Rent"}),
                    makeBookingTypeDb({cID: SALARY, cName: "Salary"})
                ];
                records.bookings.items = [
                    makeBookingDb({cID: 3, cBookDate: "2025-02-01", cBookingTypeID: RENT, cDescription: "new flat"}),
                    makeBookingDb({cID: 2, cBookDate: "2024-06-01", cBookingTypeID: SALARY, cDescription: "June"}),
                    makeBookingDb({cID: 1, cBookDate: "2024-05-01", cBookingTypeID: RENT, cDescription: "old flat"})
                ];
            }
        });
    });

    afterEach(() => {
        wrapper.unmount();
        document.body.innerHTML = "";
    });

    it("shows all bookings at first", () => {
        expect(shown()).toEqual(["new flat", "June", "old flat"]);
    });

    it("narrows down by period, type and search together", async () => {
        await typeInto(wrapper, L.filter.from, "2024-01-01");
        await typeInto(wrapper, L.filter.to, "2024-12-31");
        expect(shown()).toEqual(["June", "old flat"]);

        await pickInSelect(wrapper, L.filter.bookingTypes, [RENT]);
        expect(shown()).toEqual(["old flat"]);

        await typeInto(wrapper, L.search, "new");
        expect(shown()).toEqual([]);
        expect(wrapper.text()).toContain(L.bookingsTable.noDataText);
    });

    it("goes back to the first page when the filter changes", async () => {
        useSettingsStore().bookingsPerPage = 1;
        await flushPromises();
        wrapper.findComponent({name: "VDataTable"}).vm.$emit("update:page", 2);
        await flushPromises();
        expect(shown()).toEqual(["June"]);

        await typeInto(wrapper, L.filter.from, "2024-01-01");
        expect(shown()).toEqual(["new flat"]);
    });

    it("drops chosen types that another account does not have", async () => {
        await pickInSelect(wrapper, L.filter.bookingTypes, [SALARY]);
        expect(shown()).toEqual(["June"]);

        const records = useRecordsStore();
        records.bookingTypes.items = [makeBookingTypeDb({cID: 9, cName: "Fees"})];
        records.bookings.items = [makeBookingDb({cID: 9, cBookingTypeID: 9, cDescription: "other account"})];
        await flushPromises();

        expect(shown()).toEqual(["other account"]);
    });
});
