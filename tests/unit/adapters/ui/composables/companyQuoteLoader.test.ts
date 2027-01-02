/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {createCompanyQuoteLoader, toStockIds} from "@/adapters/ui/composables/companyQuoteLoader";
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

type Call = {
    page: number;
    signal?: AbortSignal;
    stockIds?: number[];
    resolve: () => void;
    reject: (_err: unknown) => void;
};

/**
 * A loader over four holdings, two per page, whose fetches stay pending until
 * the test settles them — so it can act while a sweep or a visible fetch is
 * still in flight.
 */
function createHarness(
    items: StockItem[] = [stock(1, 10), stock(2, 5), stock(3, 3), stock(4, 1)]
) {
    const loads: Call[] = [];
    const refreshes: Call[] = [];
    const events: string[] = [];
    const pending = (into: Call[], name: string) =>
        vi.fn((page: number, options: { signal?: AbortSignal; stockIds?: number[] }) =>
            new Promise<void>((resolve, reject) => {
                events.push(`${name}:${options.stockIds?.join(",")}`);
                into.push({page, ...options, resolve, reject});
            })
        );
    const runtime = {
        stocksPage: 1,
        isExternalDataPending: false,
        isStockClaimed: vi.fn((_stockId: number) => true),
        isStockFresh: vi.fn((_stockId: number, _maxAgeMs: number) => false),
        beginDownload: vi.fn(),
        endDownload: vi.fn(),
        beginStockLoading: vi.fn(),
        endStockLoading: vi.fn()
    };
    const loadOnlineData = pending(loads, "load");
    const refreshOnlineData = pending(refreshes, "refresh");
    const reportError = vi.fn(async () => undefined);
    const loader = createCompanyQuoteLoader({
        runtime,
        getActiveItems: () => items,
        getStocksPerPage: () => 2,
        loadOnlineData,
        refreshOnlineData,
        reportError
    });
    return {loader, loads, refreshes, events, runtime, loadOnlineData, refreshOnlineData, reportError};
}

/** Lets the loader's awaits run; every fetch it starts stays pending. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const rows = (...ids: number[]) => ids.map((cID) => ({raw: {cID}}));

/**
 * What CompanyContent does on mount: start the holding sweep, then receive
 * the table's first emit. The sweep's loads are settled and forgotten, so a
 * test sees only what follows.
 */
async function mount(h: ReturnType<typeof createHarness>, firstRows = rows(1, 2)) {
    const sweep = h.loader.sweepHoldingPages();
    // Not awaited: a first emit that fetches stays pending like every fetch here.
    void h.loader.onCurrentItems(firstRows);
    await flush();
    h.loads.forEach((call) => call.resolve());
    await sweep;
    h.loads.length = 0;
    h.events.length = 0;
    h.loadOnlineData.mockClear();
}

const abortError = () => Object.assign(new Error("Aborted"), {name: "AbortError"});

describe("createCompanyQuoteLoader", () => {
    describe("holding sweep", () => {
        it("loads every holding page under one shared sweep signal", async () => {
            const h = createHarness();

            const sweep = h.loader.sweepHoldingPages();
            await flush();

            expect(h.loads.map(({page, stockIds}) => ({page, stockIds}))).toEqual([
                {page: 1, stockIds: [1, 2]},
                {page: 2, stockIds: [3, 4]}
            ]);
            expect(h.loads[0].signal).toBe(h.loads[1].signal);

            h.loads.forEach((call) => call.resolve());
            await sweep;
            expect(h.runtime.endDownload).toHaveBeenCalledTimes(1);
            expect(h.runtime.endStockLoading).toHaveBeenCalledTimes(1);
        });

        // M1: the sweep used to share the visible-rows controller, so a page
        // click or a sort mid-sweep aborted every other holding page's load
        // and the depot chip summed only the pages that had finished.
        it("is not aborted by a page change or re-sort while it runs", async () => {
            const h = createHarness();
            const sweep = h.loader.sweepHoldingPages();
            await flush();
            const sweepSignal = h.loads[0].signal as AbortSignal;

            await h.loader.onCurrentItems(rows(1, 2)); // first emit: covered by the sweep
            const pageChange = h.loader.onCurrentItems(rows(3, 4));
            await flush();
            const resort = h.loader.onCurrentItems(rows(4, 3));
            await flush();

            expect(h.refreshes).toHaveLength(2);
            expect(h.refreshes[0].signal?.aborted).toBe(true); // superseded by the re-sort
            expect(sweepSignal.aborted).toBe(false);

            h.refreshes.forEach((call) => call.reject(abortError()));
            h.loads.forEach((call) => call.resolve());
            await Promise.all([sweep, pageChange, resort]);
            expect(h.reportError).not.toHaveBeenCalled();
        });

        it("is superseded by a newer sweep", async () => {
            const h = createHarness();
            void h.loader.sweepHoldingPages();
            await flush();
            const first = h.loads[0].signal as AbortSignal;

            void h.loader.sweepHoldingPages();
            await flush();

            expect(first.aborted).toBe(true);
            expect(h.loads[2].signal?.aborted).toBe(false);
        });

        it("reports a real failure but not an abort", async () => {
            const h = createHarness();
            const sweep = h.loader.sweepHoldingPages();
            await flush();
            h.loads[0].reject(new Error("provider down"));
            h.loads[1].resolve();
            await sweep;
            expect(h.reportError).toHaveBeenCalledWith(expect.any(Error), "loadRequiredPages");

            const h2 = createHarness();
            const sweep2 = h2.loader.sweepHoldingPages();
            await flush();
            h2.loads[0].reject(abortError());
            await sweep2;
            expect(h2.reportError).not.toHaveBeenCalled();
        });
    });

    describe("onCurrentItems", () => {
        it("skips the first emit's rows the mount sweep already covers", async () => {
            const h = createHarness();

            await mount(h);

            expect(h.refreshOnlineData).not.toHaveBeenCalled();
        });

        // L1: a remembered page holding no stock is outside the sweep. After
        // an account switch or import (quotes re-seeded with 0) neither path
        // fetched it, and its rows showed 0 prices.
        it("fetches first-emit rows on a page the sweep skipped for having no holdings", async () => {
            const h = createHarness([stock(1, 10), stock(2, 5), stock(3, 0), stock(4, 0)]);
            h.runtime.stocksPage = 2;

            await mount(h, rows(3, 4));
            await flush();

            expect(h.refreshOnlineData).toHaveBeenCalledWith(2, expect.objectContaining({stockIds: [3, 4]}));
        });

        it("does not refetch fresh first-emit rows the sweep skipped", async () => {
            const h = createHarness([stock(1, 10), stock(2, 5), stock(3, 0), stock(4, 0)]);
            h.runtime.isStockFresh.mockImplementation((id: number) => [3, 4].includes(id));

            await mount(h, rows(3, 4));

            expect(h.refreshOnlineData).not.toHaveBeenCalled();
        });

        it("fetches changed rows by id and ignores a re-emit of the same rows", async () => {
            const h = createHarness();
            await mount(h);

            const change = h.loader.onCurrentItems(rows(3, 4));
            await flush();
            expect(h.refreshOnlineData).toHaveBeenCalledWith(1, expect.objectContaining({stockIds: [3, 4]}));
            h.refreshes[0].resolve();
            await change;

            await h.loader.onCurrentItems(rows(3, 4));
            expect(h.refreshOnlineData).toHaveBeenCalledTimes(1);
        });

        it("catches up on holdings whose fetch a newer page change aborted", async () => {
            const h = createHarness([1, 2, 3, 4, 5, 6].map((id) => stock(id, id === 4 ? 0 : 10)));
            await mount(h);

            const second = h.loader.onCurrentItems(rows(3, 4));
            await flush();
            const third = h.loader.onCurrentItems(rows(5, 6));
            await flush();
            h.refreshes[0].reject(abortError());
            await second;
            expect(h.refreshes).toHaveLength(2);

            h.refreshes[1].resolve();
            await flush();
            // Stock 4 is no holding, so the depot total does not need it.
            expect(h.events).toEqual(["refresh:3,4", "refresh:5,6", "refresh:3"]);

            h.refreshes[2].resolve();
            await third;
            expect(h.refreshes).toHaveLength(3);
        });

        it("does not catch up after dispose", async () => {
            const h = createHarness();
            await mount(h);
            const change = h.loader.onCurrentItems(rows(3, 4));
            await flush();

            h.loader.dispose();
            h.refreshes[0].reject(abortError());
            await change;

            expect(h.refreshes).toHaveLength(1);
        });

        it("fetches rows that reappear after the table rendered none", async () => {
            // Every stock faded out (empty table), then one un-faded: the
            // empty render must not make the next emit look like the first.
            const h = createHarness();
            await mount(h);
            await h.loader.onCurrentItems([]);

            void h.loader.onCurrentItems(rows(1));
            await flush();

            expect(h.refreshOnlineData).toHaveBeenCalledWith(1, expect.objectContaining({stockIds: [1]}));
        });
    });

    // F1: after an FX-divisor change the visible rows are refreshed first,
    // then every other holding page, so the depot total stops mixing quotes
    // converted with the old and the new rates.
    describe("onDivisorsChanged", () => {
        async function withRenderedRows() {
            const h = createHarness();
            await mount(h);
            const change = h.loader.onCurrentItems(rows(3, 4));
            await flush();
            h.refreshes[0].resolve();
            await change;
            h.events.length = 0;
            return h;
        }

        it("does nothing before the view has rendered anything", async () => {
            const h = createHarness();

            await h.loader.onDivisorsChanged();

            expect(h.refreshOnlineData).not.toHaveBeenCalled();
            expect(h.loadOnlineData).not.toHaveBeenCalled();
        });

        it("does nothing while the table renders no rows", async () => {
            const h = createHarness();
            await mount(h);
            await h.loader.onCurrentItems([]);

            await h.loader.onDivisorsChanged();

            expect(h.refreshOnlineData).not.toHaveBeenCalled();
        });

        it("refreshes the rendered rows, then sweeps the holding pages", async () => {
            const h = await withRenderedRows();

            const run = h.loader.onDivisorsChanged();
            await flush();
            // The sweep waits for the visible refresh, so the rows it just
            // marked fresh can be skipped rather than fetched twice.
            expect(h.events).toEqual(["refresh:3,4"]);

            h.refreshes[1].resolve();
            await flush();
            expect(h.events).toEqual(["refresh:3,4", "load:1,2", "load:3,4"]);

            h.loads.forEach((call) => call.resolve());
            await run;
        });

        it("sweeps after the newer visible fetch when that one superseded the refresh", async () => {
            const h = await withRenderedRows();

            const run = h.loader.onDivisorsChanged();
            await flush();
            const resort = h.loader.onCurrentItems(rows(4, 3));
            await flush();

            h.refreshes[1].reject(abortError());
            await run;
            expect(h.loadOnlineData).not.toHaveBeenCalled();

            h.refreshes[2].resolve();
            await flush();
            expect(h.events).toEqual(["refresh:3,4", "refresh:4,3", "load:1,2", "load:3,4"]);

            h.loads.forEach((call) => call.resolve());
            await resort;
            expect(h.reportError).not.toHaveBeenCalled();
        });

        // The quotes are still waiting for the rates and are converted with the new ones.
        it("does not fetch again after the first load of the rates", async () => {
            const h = await withRenderedRows();
            h.runtime.isExternalDataPending = true;

            await h.loader.onDivisorsChanged();

            expect(h.events).toEqual([]);
        });

        it("does fetch again after it when the waiting quotes were discarded", async () => {
            const h = await withRenderedRows();
            h.runtime.isExternalDataPending = true;
            h.runtime.isStockClaimed.mockReturnValue(false);

            void h.loader.onDivisorsChanged();
            await flush();

            expect(h.events).toEqual(["refresh:3,4"]);
        });

        it("reports a failed refresh under its own context and still sweeps", async () => {
            const h = await withRenderedRows();

            const run = h.loader.onDivisorsChanged();
            await flush();
            h.refreshes[1].reject(new Error("provider down"));
            await flush();

            expect(h.reportError).toHaveBeenCalledWith(expect.any(Error), "curUsdCurEurWatcher");
            expect(h.loadOnlineData).toHaveBeenCalledTimes(2);
            h.loads.forEach((call) => call.resolve());
            await run;
        });
    });

    describe("holdings that appear while the view is open", () => {
        it("are loaded at once when no visible fetch is running, except those already claimed", async () => {
            const h = createHarness();
            await mount(h);
            h.runtime.isStockClaimed.mockImplementation((id) => id !== 4);

            void h.loader.onHoldingsAdded([3, 4]);
            await flush();

            expect(h.events).toEqual(["refresh:4"]);
        });

        it("are loaded after the visible fetch that is running, without aborting it", async () => {
            const h = createHarness();
            await mount(h, rows(2, 1));
            h.runtime.isStockClaimed.mockReturnValue(false);

            void h.loader.onCurrentItems(rows(1, 2));
            void h.loader.onHoldingsAdded([3, 4]);
            await flush();
            expect(h.events).toEqual(["refresh:1,2"]);
            expect(h.refreshes[0].signal?.aborted).toBe(false);

            h.refreshes[0].resolve();
            await flush();
            expect(h.events).toEqual(["refresh:1,2", "refresh:3,4"]);
        });
    });

    it("dispose aborts both the visible fetch and the sweep", async () => {
        const h = createHarness();
        void h.loader.sweepHoldingPages();
        await h.loader.onCurrentItems(rows(1, 2));
        void h.loader.onCurrentItems(rows(3, 4));
        await flush();

        h.loader.dispose();

        expect(h.loads[0].signal?.aborted).toBe(true);
        expect(h.refreshes[0].signal?.aborted).toBe(true);
    });
});

describe("toStockIds", () => {
    it("reads ids off Vuetify's row wrappers and plain rows, dropping non-numeric ones", () => {
        expect(toStockIds([{raw: {cID: 1}}, {cID: 2}, {raw: {}}, undefined, {cID: "3"}])).toEqual([1, 2]);
    });
});
