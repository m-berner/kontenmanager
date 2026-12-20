/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";

import {BOOKING_TYPE_ROLE, COMPONENTS, DATE} from "@/domain/constants";
import {
    accountingYearIds,
    buildAccountingRows,
    HIGHLIGHT_NAME_CLASS,
    isAllYears
} from "@/adapters/ui/composables/accountingRows";

const ALL = COMPONENTS.DIALOGS.SHOW_ACCOUNTING.ALL_YEARS_ID;
const labels = {fees: "Fees", taxes: "Taxes", sum: "Sum", winLoss: "Win/Loss"};

/** Booking types in store order, with their sums in the same order. */
const types = [
    {name: "Interest", role: BOOKING_TYPE_ROLE.OTHER, sum: 5},
    {name: "Sell", role: BOOKING_TYPE_ROLE.SELL, sum: 300},
    {name: "Deposit", role: BOOKING_TYPE_ROLE.OTHER, sum: 1000},
    {name: "Buy", role: BOOKING_TYPE_ROLE.BUY, sum: -800},
    {name: "Charges", role: BOOKING_TYPE_ROLE.OTHER, sum: -2}
];

function build(overrides: Partial<Parameters<typeof buildAccountingRows>[0]> = {}) {
    return buildAccountingRows({
        sums: types.map((type) => ({key: type.sum, value: type.name})),
        bookingTypes: types.map((type) => ({cRole: type.role})),
        taxes: 0,
        fees: 0,
        winLoss: null,
        labels,
        ...overrides
    });
}

describe("buildAccountingRows", () => {
    it("paginates every type but Buy and Sell, sorted by name, keeping store-order ids", () => {
        const {entries} = build();

        expect(entries.map((e) => [e.id, e.name])).toEqual([
            [4, "Charges"],
            [2, "Deposit"],
            [0, "Interest"]
        ]);
    });

    it("marks negative sums red", () => {
        const {entries} = build();

        expect(entries.find((e) => e.name === "Charges")?.sumClass).toBe("color-red");
        expect(entries.find((e) => e.name === "Deposit")?.sumClass).toBe("");
    });

    it("pins Buy, then Sell, then the bold sum of all types, with ids after the entries'", () => {
        const {summary} = build();

        expect(summary.map((e) => [e.id, e.name, e.sum])).toEqual([
            [5, "Buy", -800],
            [6, "Sell", 300],
            [7, "Sum", 503]
        ]);
        expect(summary[0].nameClass).toBe(HIGHLIGHT_NAME_CLASS);
        expect(summary[0].sumClass).toBe("color-red");
        expect(summary[2].nameClass).toBe("font-weight-bold");
        expect(summary[2].sumClass).toBe("font-weight-bold");
    });

    it("adds Fees and Taxes before the sum when either is non-zero, and includes them in it", () => {
        const {summary} = build({fees: -10, taxes: 0});

        expect(summary.map((e) => [e.name, e.sum])).toEqual([
            ["Buy", -800],
            ["Sell", 300],
            ["Fees", -10],
            ["Taxes", 0],
            ["Sum", 493]
        ]);
        expect(summary.find((e) => e.name === "Fees")?.sumClass).toBe("color-red");
    });

    it("shows a net tax refund in the normal color", () => {
        const {summary} = build({taxes: 12});

        expect(summary.find((e) => e.name === "Taxes")?.sumClass).toBe("");
    });

    it("makes a negative total bold and red", () => {
        const {summary} = build({fees: -1000});

        expect(summary.find((e) => e.name === "Sum")?.sumClass).toBe("font-weight-bold color-red");
    });

    it("adds the win/loss row after the sum, only when the account has sales", () => {
        expect(build({winLoss: null}).summary.map((e) => e.name)).not.toContain("Win/Loss");

        const {summary} = build({winLoss: -40});

        expect(summary.at(-1)).toMatchObject({name: "Win/Loss", sum: -40, sumClass: "color-red"});
        expect(summary.at(-2)?.name).toBe("Sum");
    });

    it("keeps a zero win/loss row for an account with sales", () => {
        expect(build({winLoss: 0}).summary.at(-1)).toMatchObject({name: "Win/Loss", sum: 0});
    });

    it("treats a sum with no booking type at its index as an ordinary row", () => {
        const {entries} = build({bookingTypes: []});

        expect(entries).toHaveLength(types.length);
    });
});

describe("accountingYearIds", () => {
    it("lists All Years first, then the years newest first", () => {
        expect(accountingYearIds(new Set([2022, 2024, 2023]), false)).toEqual([ALL, 2024, 2023, 2022]);
    });

    it("offers the undated entry last, only when undated bookings exist", () => {
        expect(accountingYearIds([2024], true)).toEqual([ALL, 2024, DATE.UNDATED_YEAR]);
    });
});

describe("isAllYears", () => {
    it.each([
        [ALL, true],
        [null, true],
        [2024, false],
        [DATE.UNDATED_YEAR, false]
    ])("%s -> %s", (year, expected) => {
        expect(isAllYears(year)).toBe(expected);
    });
});
