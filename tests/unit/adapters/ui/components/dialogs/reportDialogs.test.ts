/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** What the three overview dialogs show; how their figures are calculated is tested in the domain. */

import type {VueWrapper} from "@vue/test-utils";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {BOOKING_TYPE_ROLE, DATE} from "@/domain/constants";
import en from "@/adapters/ui/_locales/en/gui.json";
import ShowAccounting from "@/adapters/ui/components/dialogs/ShowAccounting.vue";
import ShowDividend from "@/adapters/ui/components/dialogs/ShowDividend.vue";
import ShowWinLoss from "@/adapters/ui/components/dialogs/ShowWinLoss.vue";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {mountWithApp, pickInSelect} from "@test/mount";
import {makeBookingDb, makeBookingTypeDb} from "@test/usecases";

const D = en.components.dialogs;
const STOCK = 9;
const [BUY, SELL, DIVIDEND, RENT] = [71, 72, 73, 74];

let wrapper: VueWrapper;

/** The visible cells of every row; the first column (the id) is hidden. */
const rows = () => wrapper.findAll("tr.table-row").map((row) =>
    row.findAll("td:not(.d-none)").map((cell) => cell.text())
);

async function setup(component: typeof ShowWinLoss, bookings: Array<Parameters<typeof makeBookingDb>[0]>) {
    wrapper = await mountWithApp(component, {
        beforeMount: () => {
            const records = useRecordsStore();
            useRuntimeStore().activeId = STOCK;
            records.bookingTypes.items = [
                makeBookingTypeDb({cID: BUY, cName: "Buy", cRole: BOOKING_TYPE_ROLE.BUY}),
                makeBookingTypeDb({cID: SELL, cName: "Sell", cRole: BOOKING_TYPE_ROLE.SELL}),
                makeBookingTypeDb({cID: DIVIDEND, cName: "Dividend", cRole: BOOKING_TYPE_ROLE.DIVIDEND}),
                makeBookingTypeDb({cID: RENT, cName: "Rent"})
            ];
            records.bookings.items = bookings.map((booking, i) => makeBookingDb({cID: i + 1, ...booking}));
        }
    });
}

beforeEach(() => {
    document.body.innerHTML = "";
});

afterEach(() => {
    wrapper.unmount();
});

describe("ShowWinLoss", () => {
    it("lists the sales and their sum", async () => {
        await setup(ShowWinLoss, [
            {cStockID: STOCK, cBookingTypeID: BUY, cCount: 10, cDebit: 100, cBookDate: "2023-01-01"},
            {cStockID: STOCK, cBookingTypeID: SELL, cCount: 4, cCredit: 70, cBookDate: "2024-01-01"},
            {cStockID: STOCK, cBookingTypeID: SELL, cCount: 5, cCredit: 40, cBookDate: "2024-02-01"}
        ]);

        const all = rows();
        expect(all).toHaveLength(3);
        expect(all).toContainEqual(["Jan 1, 2024", "4", "$70.00", "$30.00"]);
        expect(all).toContainEqual(["Feb 1, 2024", "5", "$40.00", "-$10.00"]);
        expect(all[2]).toEqual([D.showWinLoss.total, "$20.00"]);
    });

    it("names a sale without a known purchase instead of counting it as a gain", async () => {
        await setup(ShowWinLoss, [
            {cStockID: STOCK, cBookingTypeID: SELL, cCount: 4, cCredit: 70, cBookDate: "2024-01-01"}
        ]);

        expect(rows()).toEqual([
            ["Jan 1, 2024", "4", "$70.00", D.showWinLoss.unknownCost],
            [D.showWinLoss.total, "$0.00"]
        ]);
    });

    it("shows no sum without sales", async () => {
        await setup(ShowWinLoss, []);

        expect(wrapper.find("#win-loss-total").exists()).toBe(false);
        expect(wrapper.text()).toContain(D.showWinLoss.noDataText);
    });
});

describe("ShowDividend", () => {
    // Formatting "" as a date throws, which would leave the whole dialog blank.
    it("leaves the date empty for a dividend without an ex-date", async () => {
        await setup(ShowDividend as typeof ShowWinLoss, [
            {cStockID: STOCK, cBookingTypeID: DIVIDEND, cCount: 10, cCredit: 50, cExDate: "2024-05-17"},
            {cStockID: STOCK, cBookingTypeID: DIVIDEND, cCount: 10, cCredit: 25, cExDate: ""},
            {cStockID: STOCK + 1, cBookingTypeID: DIVIDEND, cCount: 10, cCredit: 99, cExDate: "2024-05-17"}
        ]);

        expect(rows()).toHaveLength(2);
        expect(rows()).toEqual(expect.arrayContaining([["May 17, 2024", "$50.00"], ["", "$25.00"]]));
    });

    it("shows a dividend the bank took back as a negative amount", async () => {
        await setup(ShowDividend as typeof ShowWinLoss, [
            {cStockID: STOCK, cBookingTypeID: DIVIDEND, cCount: 10, cDebit: 50, cExDate: "2024-05-17"}
        ]);

        expect(rows()).toEqual([["May 17, 2024", "-$50.00"]]);
        expect(wrapper.find("td.color-red").text()).toBe("-$50.00");
    });
});

describe("ShowAccounting", () => {
    const amount = (name: string) => rows().find((row) => row[0] === name)?.[1];
    const years = () => {
        const select = wrapper.findAllComponents({name: "VSelect"})
            .find((c) => c.props("label") === D.showAccounting.year)!;
        return select.props("items") as Array<{ id: number; title: string }>;
    };

    it("shows all years first, then the chosen one, and all again when cleared", async () => {
        await setup(ShowAccounting as typeof ShowWinLoss, [
            {cBookingTypeID: RENT, cCredit: 100, cBookDate: "2023-03-01"},
            {cBookingTypeID: RENT, cCredit: 40, cBookDate: "2024-03-01"}
        ]);
        expect(amount("Rent")).toBe("$140.00");
        expect(amount(D.showAccounting.sum)).toBe("$140.00");

        await pickInSelect(wrapper, D.showAccounting.year, 2024);
        expect(amount("Rent")).toBe("$40.00");
        expect(amount(D.showAccounting.sum)).toBe("$40.00");

        await pickInSelect(wrapper, D.showAccounting.year, null);
        expect(amount("Rent")).toBe("$140.00");
    });

    it("offers the bookings without a date as an entry of their own", async () => {
        await setup(ShowAccounting as typeof ShowWinLoss, [
            {cBookingTypeID: RENT, cCredit: 100, cBookDate: "2023-03-01"},
            {cBookingTypeID: RENT, cCredit: 7, cBookDate: ""}
        ]);
        expect(years().map((year) => year.title)).toEqual(
            expect.arrayContaining([D.showAccounting.allYears, "2023", D.showAccounting.undated])
        );

        await pickInSelect(wrapper, D.showAccounting.year, DATE.UNDATED_YEAR);
        expect(amount("Rent")).toBe("$7.00");
    });

    it("shows the trading result only when there is a sale", async () => {
        const buy = {cStockID: STOCK, cBookingTypeID: BUY, cCount: 10, cDebit: 100, cBookDate: "2023-01-01"};
        await setup(ShowAccounting as typeof ShowWinLoss, [buy]);
        expect(amount(D.showAccounting.winLoss)).toBeUndefined();
        wrapper.unmount();

        await setup(ShowAccounting as typeof ShowWinLoss, [
            buy, {cStockID: STOCK, cBookingTypeID: SELL, cCount: 4, cCredit: 70, cBookDate: "2024-01-01"}
        ]);
        expect(amount(D.showAccounting.winLoss)).toBe("$30.00");
    });
});
