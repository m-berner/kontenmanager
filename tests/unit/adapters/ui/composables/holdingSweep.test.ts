/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";
import {planHoldingSweep} from "@/adapters/ui/composables/holdingSweep";
import {DATE} from "@/domain/constants";
import type {StockItem} from "@/domain/types";

function stock(cID: number, mPortfolio: number): StockItem {
    return {
        cID,
        cCompany: `Company ${cID}`,
        cISIN: `DE${String(cID).padStart(10, "0")}`,
        cSymbol: "",
        cFadeOut: 0,
        cFirstPage: 0,
        cURL: "",
        cMeetingDay: DATE.ISO,
        cQuarterDay: DATE.ISO,
        cAccountNumberID: 1,
        cAskDates: DATE.ISO,
        mPortfolio
    };
}

const nothingFresh = (): boolean => false;

describe("planHoldingSweep", () => {
    it("requests every page with a holding, with all of its stocks", () => {
        const items = [stock(1, 10), stock(2, 5), stock(3, 1), stock(4, 0)];

        expect(planHoldingSweep(items, 2, 1, nothingFresh)).toEqual([
            {page: 1, stockIds: [1, 2]},
            {page: 2, stockIds: [3, 4]}
        ]);
    });

    it("skips a page without holdings but keeps sweeping past it", () => {
        // Pinned stocks without holdings sort ahead of unpinned ones with
        // holdings, so an empty page is no stop signal.
        const items = [stock(1, 10), stock(2, 0), stock(3, 0), stock(4, 3)];

        expect(planHoldingSweep(items, 1, 1, nothingFresh)).toEqual([
            {page: 1, stockIds: [1]},
            {page: 4, stockIds: [4]}
        ]);
    });

    it("checks the whole page, not just its first item", () => {
        const items = [stock(1, 0), stock(2, 7)];

        expect(planHoldingSweep(items, 2, 1, nothingFresh)).toEqual([
            {page: 1, stockIds: [1, 2]}
        ]);
    });

    it("treats a holding below the 0.1-share threshold as none", () => {
        const items = [stock(1, 0.05), stock(2, 0.1)];

        expect(planHoldingSweep(items, 1, 1, nothingFresh)).toEqual([
            {page: 2, stockIds: [2]}
        ]);
    });

    it("leaves out fresh stocks and skips a page whose stocks are all fresh", () => {
        const items = [stock(1, 10), stock(2, 5), stock(3, 1), stock(4, 1)];
        const fresh = new Set([1, 3, 4]);

        expect(planHoldingSweep(items, 2, 1, (id) => fresh.has(id))).toEqual([
            {page: 1, stockIds: [2]}
        ]);
    });

    it("re-fetches a default-order page's off-screen stocks after a sorted visible refresh", () => {
        // F10: sorted page 1 showed stocks 4 and 3, and the visible refresh
        // marked exactly those fresh. Default-order page 1 holds 1 and 2,
        // which still carry quotes from the old divisors. A page-number
        // marker ("page 1 is fresh") skipped them; per-stock freshness does not.
        const items = [stock(1, 10), stock(2, 8), stock(3, 2), stock(4, 1)];
        const freshFromSortedRefresh = new Set([4, 3]);

        expect(planHoldingSweep(items, 2, 1, (id) => freshFromSortedRefresh.has(id))).toEqual([
            {page: 1, stockIds: [1, 2]}
        ]);
    });

    it("starts at startPage", () => {
        // The sweep itself always passes 1 (M2: starting at the remembered
        // page left page 1's largest holdings unquoted); the parameter is kept
        // for the caller, so its bound is pinned here.
        const items = [stock(1, 10), stock(2, 5), stock(3, 1)];

        expect(planHoldingSweep(items, 1, 2, nothingFresh).map((r) => r.page)).toEqual([2, 3]);
        expect(planHoldingSweep(items, 1, 1, nothingFresh).map((r) => r.page)).toEqual([1, 2, 3]);
    });

    it("plans nothing for an empty list or a non-positive page size", () => {
        expect(planHoldingSweep([], 10, 1, nothingFresh)).toEqual([]);
        expect(planHoldingSweep([stock(1, 1)], 0, 1, nothingFresh)).toEqual([]);
    });
});
