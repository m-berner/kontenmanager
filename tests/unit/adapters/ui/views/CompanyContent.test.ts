/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The company table: which figures it shows, which it leaves empty, and when
 * it loads quotes. The loading order itself is tested in companyQuoteLoader.test.ts.
 */

import {flushPromises, type VueWrapper} from "@vue/test-utils";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

const loadOnlineData = vi.fn();
const refreshOnlineData = vi.fn();
vi.mock("@/adapters/ui/composables/useOnlineStockData", () => ({
    useOnlineStockData: () => ({loadOnlineData, refreshOnlineData, refreshAllOnlineData: vi.fn()})
}));

import {BOOKING_TYPE_ROLE} from "@/domain/constants";
import type {StockItem} from "@/domain/types";
import en from "@/adapters/ui/_locales/en/gui.json";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import CompanyContent from "@/adapters/ui/views/CompanyContent.vue";
import {createTestAdapters, mountWithApp} from "@test/mount";
import {makeBookingDb, makeBookingTypeDb, makeStockDb} from "@test/usecases";

const BUY = 71;
const COLUMN = {company: 2, quarter: 4, meeting: 5, count: 6, change: 7, min: 8, price: 9, max: 10};

type Row = Partial<StockItem> & { cID: number; bought?: number };

describe("CompanyContent", () => {
    let wrapper: VueWrapper;

    /** Every bought share costs 10. */
    async function setup(stocks: Row[], prepare: () => void = () => undefined) {
        const adapters = createTestAdapters();
        wrapper = await mountWithApp(CompanyContent, {
            adapters,
            beforeMount: () => {
                const records = useRecordsStore();
                records.bookingTypes.items = [makeBookingTypeDb({cID: BUY, cRole: BOOKING_TYPE_ROLE.BUY})];
                records.stocks.items = stocks.map(({bought: _bought, ...stock}) => ({
                    ...makeStockDb({cCompany: `Company ${stock.cID}`, ...stock}), mValue: 0, mMin: 0, mMax: 0, ...stock
                }));
                records.bookings.items = stocks.filter((stock) => stock.bought).map((stock) => makeBookingDb({
                    cID: stock.cID, cStockID: stock.cID, cBookingTypeID: BUY,
                    cCount: stock.bought, cDebit: stock.bought! * 10
                }));
                prepare();
            }
        });
        return adapters.alertAdapter;
    }

    const cell = (row: number, column: number) =>
        wrapper.findAll("tr.table-row")[row].findAll("td")[column].text();
    const companies = () => wrapper.findAll("tr.table-row").map((row) => row.findAll("td")[COLUMN.company].text());

    beforeEach(() => {
        loadOnlineData.mockReset().mockResolvedValue(undefined);
        refreshOnlineData.mockReset().mockResolvedValue(undefined);
    });

    afterEach(() => {
        wrapper.unmount();
        document.body.innerHTML = "";
    });

    it("shows the figures of a held company with a quote", async () => {
        await setup([{
            cID: 1, bought: 2.5, mValue: 12, mMin: 8, mMax: 15, cQuarterDay: "2027-02-03", cMeetingDay: "2027-05-17"
        }]);

        expect(cell(0, COLUMN.quarter)).toBe("Feb 3, 2027");
        expect(cell(0, COLUMN.meeting)).toBe("May 17, 2027");
        expect(cell(0, COLUMN.count)).toBe("2.5");
        expect(cell(0, COLUMN.change)).toBe("$5.00");
        expect(cell(0, COLUMN.min)).toBe("$8.00");
        expect(cell(0, COLUMN.price)).toBe("$12.000");
        expect(cell(0, COLUMN.max)).toBe("$15.00");
    });

    // A missing quote is 0 in the store: shown, it would be a total loss.
    it("leaves price and gain empty while there is no quote", async () => {
        await setup([{cID: 1, bought: 2}]);

        expect(cell(0, COLUMN.count)).toBe("2");
        for (const column of [COLUMN.change, COLUMN.min, COLUMN.price, COLUMN.max]) {
            expect(cell(0, column)).toBe("");
        }
    });

    it("shows a price but no holding for a company that is only watched or sold out", async () => {
        await setup([{cID: 1, mValue: 12}, {cID: 2, bought: 0.05, mValue: 12}]);

        for (const row of [0, 1]) {
            expect(cell(row, COLUMN.price)).toBe("$12.000");
            expect(cell(row, COLUMN.count)).toBe("");
            expect(cell(row, COLUMN.change)).toBe("");
        }
    });

    it.each(["", "1970-01-01", "2024-02-31", "2024-01-15T00:00:00"])("leaves the date \"%s\" empty", async (date) => {
        await setup([{cID: 1, cQuarterDay: date, cMeetingDay: date}]);

        expect(cell(0, COLUMN.quarter)).toBe("");
        expect(cell(0, COLUMN.meeting)).toBe("");
    });

    it("loads the quotes of the held companies when it opens", async () => {
        await setup([{cID: 1, bought: 2}, {cID: 2, bought: 3}]);

        const ids = loadOnlineData.mock.calls.flatMap(([, options]) => options.stockIds);
        expect(ids.sort()).toEqual([1, 2]);
        expect(useRuntimeStore().isDownloading).toBe(false);
    });

    // The page is remembered while another account, with fewer companies, is opened.
    it("opens the last page when the remembered one no longer exists", async () => {
        await setup([{cID: 1, bought: 3}, {cID: 2, bought: 2}, {cID: 3, bought: 1}], () => {
            useSettingsStore().stocksPerPage = 2;
            useRuntimeStore().stocksPage = 7;
        });

        expect(useRuntimeStore().stocksPage).toBe(2);
        expect(companies()).toEqual(["Company 3"]);
    });

    it("remembers the page the user goes to", async () => {
        await setup([{cID: 1, bought: 3}, {cID: 2, bought: 2}, {cID: 3, bought: 1}], () => {
            useSettingsStore().stocksPerPage = 2;
        });
        wrapper.findComponent({name: "VDataTable"}).vm.$emit("update:page", 2);
        await flushPromises();

        expect(useRuntimeStore().stocksPage).toBe(2);
        expect(companies()).toEqual(["Company 3"]);
    });

    it.each(["curUsd", "curEur"] as const)("loads the shown quotes again when %s changes", async (rate) => {
        await setup([{cID: 1, bought: 2}]);
        expect(refreshOnlineData).not.toHaveBeenCalled();

        useRuntimeStore()[rate] = 1.1;
        await flushPromises();

        expect(refreshOnlineData).toHaveBeenCalledTimes(1);
        expect(refreshOnlineData.mock.calls[0][1].stockIds).toEqual([1]);
    });

    // Without any exchange rate no divisor changes, so the provider itself must trigger the load.
    it("loads the shown quotes again when the provider changes", async () => {
        await setup([{cID: 1, bought: 2}]);

        useSettingsStore().service = "goyax";
        await flushPromises();

        expect(refreshOnlineData).toHaveBeenCalledTimes(1);
        expect(refreshOnlineData.mock.calls[0][1].stockIds).toEqual([1]);
    });

    // An undo offered on the home view can be clicked here and bring back a whole account.
    it("loads the quotes of holdings that appear on another page while it is open", async () => {
        await setup([{cID: 1, bought: 1}], () => {
            useSettingsStore().stocksPerPage = 2;
        });
        loadOnlineData.mockClear();
        refreshOnlineData.mockClear();

        const records = useRecordsStore();
        const ids = [11, 12, 13, 14, 15];
        records.bookings.items = ids.map((cID) => makeBookingDb({
            cID, cStockID: cID, cBookingTypeID: BUY, cCount: 100 - cID, cDebit: 10
        }));
        records.stocks.items = ids.map((cID) => ({
            ...makeStockDb({cID, cCompany: `Company ${cID}`}), mValue: 0, mMin: 0, mMax: 0
        }));
        await flushPromises();

        const loaded = [...loadOnlineData.mock.calls, ...refreshOnlineData.mock.calls]
            .flatMap(([, options]) => options.stockIds);
        expect([...new Set(loaded)].sort()).toEqual(ids);
    });

    it("reports quotes that cannot be loaded", async () => {
        const failure = new Error("offline");
        loadOnlineData.mockRejectedValue(failure);
        const alerts = await setup([{cID: 1, bought: 2}]);

        expect(alerts.feedbackError).toHaveBeenCalledWith(
            en.views.companyContent.errorTitle, failure, expect.anything()
        );
    });

    it("stops loading when the view is left", async () => {
        loadOnlineData.mockReturnValue(new Promise(() => undefined));
        await setup([{cID: 1, bought: 2}]);
        const {signal} = loadOnlineData.mock.calls[0][1];
        expect(signal.aborted).toBe(false);

        wrapper.unmount();

        expect(signal.aborted).toBe(true);
    });
});
