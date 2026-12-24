/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The quote loader together with the real `useOnlineStockData` and stores; only
 * the network is faked. `companyQuoteLoader.test.ts` fakes the loads, so it
 * cannot see a load discarding quotes because another one claimed the stocks.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {setActiveTestPinia} from "@test/pinia";
import {createCompanyQuoteLoader} from "@/adapters/ui/composables/companyQuoteLoader";
import {useOnlineStockData} from "@/adapters/ui/composables/useOnlineStockData";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {useStocksStore} from "@/adapters/ui/stores/stocks";
import type {OnlineStorageData, StockItem} from "@/domain/types";

const pending: Array<() => void> = [];

/** Answers with 150 for every stock once settled; rejects on abort, like the real adapter. */
const fetchMinRateMaxData = vi.fn(
    (request: OnlineStorageData[], _getStorage: unknown, options: { signal: AbortSignal }) =>
        new Promise((resolve, reject) => {
            options.signal.addEventListener("abort", () =>
                reject(Object.assign(new Error("Aborted"), {name: "AbortError"}))
            );
            pending.push(() => resolve({
                data: request.map((r) => ({...r, min: "100", rate: "150", max: "200", cur: "EUR"})),
                failedIsins: []
            }));
        })
);

vi.mock("@/adapters/context", () => ({
    useAdapters: () => ({
        fetchAdapter: {
            fetchMinRateMaxData,
            fetchDateData: vi.fn().mockResolvedValue([]),
            fetchExchangesData: vi.fn().mockResolvedValue([])
        },
        storageAdapter: () => ({getStorage: vi.fn()}),
        alertAdapter: {feedbackInfo: vi.fn(), feedbackError: vi.fn()},
        repositories: {stocks: {updateDates: vi.fn()}}
    })
}));

const holding = (cID: number): StockItem => ({
    cID,
    cCompany: `Company ${cID}`,
    cISIN: `DE${cID}`,
    cSymbol: `S${cID}`,
    cFadeOut: 0,
    cFirstPage: 0,
    cURL: "",
    cMeetingDay: "2999-01-01",
    cQuarterDay: "2999-01-01",
    cAccountNumberID: 1,
    cAskDates: "2999-01-01",
    mValue: 0
});

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("company view quote loading", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setActiveTestPinia();
        pending.length = 0;
    });

    it.each([
        {name: "no page change", pages: []},
        {name: "one page change", pages: [2]},
        {name: "two page changes", pages: [2, 3]},
        {name: "a page change and back", pages: [2, 1]}
    ])("gives every holding a quote after $name during the sweep", async ({pages}) => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();
        settings.activeAccountId = 1;
        settings.stocksPerPage = 1;
        stocks.items = [1, 2, 3].map(holding);
        const loader = createCompanyQuoteLoader({
            runtime: useRuntimeStore(),
            getActiveItems: () => stocks.items.map((s) => ({...s, mPortfolio: 10})),
            getStocksPerPage: () => 1,
            ...useOnlineStockData((key) => key),
            reportError: async (err) => {
                throw err;
            }
        });

        const running = [loader.sweepHoldingPages(), loader.onCurrentItems([{cID: 1}])];
        for (const page of pages) running.push(loader.onCurrentItems([{cID: page}]));
        while (pending.length > 0) {
            pending.splice(0).forEach((settle) => settle());
            await flush();
        }
        await Promise.all(running);

        expect(stocks.items.map((s) => s.mValue)).toEqual([150, 150, 150]);
        expect(useRuntimeStore().isDownloading).toBe(false);
    });

    // An edited stock or another page size clears every claim, but starts no load.
    it("gives every holding a quote when the claims are cleared during the sweep", async () => {
        const stocks = useStocksStore();
        const runtime = useRuntimeStore();
        const settings = useSettingsStore();
        settings.activeAccountId = 1;
        settings.stocksPerPage = 2;
        stocks.items = [1, 2, 3].map(holding);
        const loader = createCompanyQuoteLoader({
            runtime,
            getActiveItems: () => stocks.items.map((s) => ({...s, mPortfolio: 10})),
            getStocksPerPage: () => 2,
            ...useOnlineStockData((key) => key),
            reportError: async (err) => {
                throw err;
            }
        });

        const sweep = loader.sweepHoldingPages();
        runtime.clearStocksPages();
        while (pending.length > 0) {
            pending.splice(0).forEach((settle) => settle());
            await flush();
        }
        await sweep;

        expect(stocks.items.map((s) => s.mValue)).toEqual([150, 150, 150]);
        expect(fetchMinRateMaxData).toHaveBeenCalledTimes(4); // two pages, each once again
    });

    it("updates every stock although the page size changes meanwhile", async () => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();
        settings.activeAccountId = 1;
        settings.stocksPerPage = 2;
        stocks.items = [1, 2, 3, 4].map(holding);

        const update = useOnlineStockData((key) => key)
            .refreshAllOnlineData({signal: new AbortController().signal});
        settings.stocksPerPage = 1;
        while (pending.length > 0) {
            pending.splice(0).forEach((settle) => settle());
            await flush();
        }
        await update;

        expect(stocks.items.map((s) => s.mValue)).toEqual([150, 150, 150, 150]);
    });
});
