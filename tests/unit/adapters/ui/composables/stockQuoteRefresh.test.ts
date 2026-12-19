/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {
    refreshQuoteIfIsinChanged,
    refreshStockQuote
} from "@/adapters/ui/composables/stockQuoteRefresh";

function createDeps(refresh: () => Promise<unknown> = async () => undefined) {
    const events: string[] = [];
    const runtime = {
        beginDownload: vi.fn(() => events.push("beginDownload")),
        endDownload: vi.fn(() => events.push("endDownload")),
        beginStockLoading: vi.fn(() => events.push("beginStockLoading")),
        endStockLoading: vi.fn(() => events.push("endStockLoading"))
    };
    const refreshOnlineData = vi.fn(async () => {
        events.push("refresh");
        return refresh();
    });
    return {deps: {runtime, refreshOnlineData}, events, runtime, refreshOnlineData};
}

describe("refreshStockQuote", () => {
    it("fetches the one stock by id, bracketed with both loading flags", async () => {
        const {deps, events, refreshOnlineData} = createDeps();

        await refreshStockQuote(deps, 3, 42, "TEST");

        expect(refreshOnlineData).toHaveBeenCalledWith(3, {stockIds: [42]});
        expect(events).toEqual([
            "beginDownload", "beginStockLoading", "refresh", "endStockLoading", "endDownload"
        ]);
    });

    it("swallows a failed fetch and still releases both flags", async () => {
        // The save before it is committed: a throw here used to surface as a
        // save error right after the success message.
        const {deps, runtime} = createDeps(async () => {
            throw new Error("provider timeout");
        });

        await expect(refreshStockQuote(deps, 1, 42, "TEST")).resolves.toBeUndefined();
        expect(runtime.endStockLoading).toHaveBeenCalledTimes(1);
        expect(runtime.endDownload).toHaveBeenCalledTimes(1);
    });
});

// M3: an ISIN correction drops the row's quote while its id stays the same,
// so CompanyContent.onCurrentItems (which compares ids) never re-fetches it.
describe("refreshQuoteIfIsinChanged (UpdateStock)", () => {
    it("refreshes the edited stock's quote after an ISIN correction", async () => {
        const {deps, refreshOnlineData} = createDeps();

        const ran = await refreshQuoteIfIsinChanged(deps, {
            previousIsin: "DE0007164600",
            nextIsin: "DE0007100000",
            stockId: 7,
            page: 2
        });

        expect(ran).toBe(true);
        expect(refreshOnlineData).toHaveBeenCalledWith(2, {stockIds: [7]});
    });

    it("refreshes when an ISIN is set on a stock that had none", async () => {
        const {deps, refreshOnlineData} = createDeps();

        await refreshQuoteIfIsinChanged(deps, {previousIsin: "", nextIsin: "DE0007164600", stockId: 7, page: 1});

        expect(refreshOnlineData).toHaveBeenCalledTimes(1);
    });

    it("makes no request when the ISIN is unchanged (the quote is kept)", async () => {
        const {deps, runtime, refreshOnlineData} = createDeps();

        const ran = await refreshQuoteIfIsinChanged(deps, {
            previousIsin: "DE0007164600",
            nextIsin: "DE0007164600",
            stockId: 7,
            page: 1
        });

        expect(ran).toBe(false);
        expect(refreshOnlineData).not.toHaveBeenCalled();
        expect(runtime.beginDownload).not.toHaveBeenCalled();
    });

    it("does not throw when the refresh fails", async () => {
        const {deps} = createDeps(async () => {
            throw new Error("network down");
        });

        await expect(refreshQuoteIfIsinChanged(deps, {
            previousIsin: "A",
            nextIsin: "B",
            stockId: 7,
            page: 1
        })).resolves.toBe(true);
    });
});
