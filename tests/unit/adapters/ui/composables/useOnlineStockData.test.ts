/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {setActiveTestPinia} from "@test/pinia";
import {useAccountsStore} from "@/adapters/ui/stores/accounts";
import {useStocksStore} from "@/adapters/ui/stores/stocks";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {useOnlineStockData} from "@/adapters/ui/composables/useOnlineStockData";
import {DATE} from "@/domain/constants";
import type {StockItem} from "@/domain/types";

const fetchMinRateMaxData = vi.fn();
const fetchDateData = vi.fn();
const fetchExchangesData = vi.fn().mockResolvedValue([]);
const getStorage = vi.fn().mockResolvedValue({});
const feedbackInfo = vi.fn();
const stocksUpdateDates = vi.fn().mockResolvedValue(true);

vi.mock("@/adapters/context", () => ({
    useAdapters: () => ({
        fetchAdapter: {fetchMinRateMaxData, fetchDateData, fetchExchangesData, clearCache: vi.fn()},
        storageAdapter: () => ({getStorage}),
        browserAdapter: {getUserLocale: () => "de-DE"},
        alertAdapter: {feedbackInfo, feedbackError: vi.fn()},
        repositories: {stocks: {updateDates: stocksUpdateDates}}
    })
}));

function createSampleStock(overrides: Partial<StockItem> = {}): StockItem {
    return {
        cID: 1,
        cCompany: "Test Company",
        cISIN: "US1234567890",
        cSymbol: "TEST",
        cFadeOut: 0,
        cFirstPage: 0,
        cURL: "",
        cMeetingDay: DATE.ISO,
        cQuarterDay: DATE.ISO,
        cAccountNumberID: 1,
        cAskDates: DATE.ISO,
        ...overrides
    };
}

const t = (key: string, params?: Record<string, unknown>): string =>
    params ? `${key} ${JSON.stringify(params)}` : key;

describe("useOnlineStockData", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setActiveTestPinia();
    });

    it("loadOnlineData updates stock prices and marks page as loaded", async () => {
        const stocks = useStocksStore();
        const runtime = useRuntimeStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];

        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "US123", min: "50", rate: "150", max: "250", cur: "EUR"}],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([
            {key: 1, value: {gm: 1738944000000, qf: 1738944000000}}
        ]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1);

        const updated = stocks.items[0];
        expect(updated.mValue).toBe(150);
        expect(updated.mMin).toBe(50);
        expect(updated.mMax).toBe(250);
        expect(updated.cMeetingDay).not.toBe(DATE.ISO);
        expect(runtime.loadedStocksAt.has(1)).toBe(true);

        // cMeetingDay/cQuarterDay/cAskDates are persisted columns — without this
        // write-back, cAskDates 7-day re-fetch throttle would reset on reload.
        // Only the three date columns, never the whole in-memory copy (a
        // full-record put could revert a concurrent edit or resurrect a delete).
        expect(stocksUpdateDates).toHaveBeenCalledTimes(1);
        expect(stocksUpdateDates).toHaveBeenCalledWith(1, "US123", {
            cMeetingDay: updated.cMeetingDay,
            cQuarterDay: updated.cQuarterDay,
            cAskDates: updated.cAskDates
        });
    });

    it("keeps a stored future date when the page lists only the other one", async () => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        // Quarter day past (so a date fetch is due), meeting day still ahead.
        stocks.items = [createSampleStock({
            cID: 1, cISIN: "US123", mValue: 0,
            cMeetingDay: "2999-05-10", cQuarterDay: "2020-11-05", cAskDates: DATE.ISO
        })];

        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "US123", min: "50", rate: "150", max: "250", cur: "EUR"}],
            failedIsins: []
        });
        // Only the next quarterly date was found; no AGM row on the page.
        fetchDateData.mockResolvedValue([
            {key: 1, value: {gm: 0, qf: Date.UTC(2999, 1, 10)}}
        ]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1);

        expect(stocks.items[0].cMeetingDay).toBe("2999-05-10");
        expect(stocks.items[0].cQuarterDay).toBe("2999-02-10");
        expect(stocksUpdateDates).toHaveBeenCalledWith(1, "US123", expect.objectContaining({
            cMeetingDay: "2999-05-10", cQuarterDay: "2999-02-10"
        }));
    });

    it("still clears a past date the page no longer lists", async () => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({
            cID: 1, cISIN: "US123", mValue: 0,
            cMeetingDay: "2020-05-10", cQuarterDay: "2020-11-05", cAskDates: DATE.ISO
        })];

        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "US123", min: "50", rate: "150", max: "250", cur: "EUR"}],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([{key: 1, value: {gm: 0, qf: 0}}]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1);

        expect(stocks.items[0].cMeetingDay).toBe(DATE.ISO);
        expect(stocks.items[0].cQuarterDay).toBe(DATE.ISO);
    });

    it("does not write to the database when no date data came back", async () => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];

        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "US123", min: "50", rate: "150", max: "250", cur: "EUR"}],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1);

        // A price-only refresh must not turn into a DB write on every poll.
        expect(stocks.items[0].mValue).toBe(150);
        expect(stocksUpdateDates).not.toHaveBeenCalled();
    });

    it("does not mark the stock fresh when the account was switched during the date write", async () => {
        const stocks = useStocksStore();
        const runtime = useRuntimeStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];

        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "US123", min: "50", rate: "150", max: "250", cur: "EUR"}],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([
            {key: 1, value: {gm: 1738944000000, qf: 1738944000000}}
        ]);
        // An account switch lands while the dates are persisted.
        stocksUpdateDates.mockImplementationOnce(async () => {
            runtime.clearStocksPages();
            stocks.items = [createSampleStock({cID: 2, cISIN: "US456", mValue: 0})];
            return true;
        });

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1);

        expect(runtime.loadedStocksAt.has(1)).toBe(false);
        expect(fetchMinRateMaxData).toHaveBeenCalledTimes(1);
    });

    it("still marks the stock loaded when persisting fetched dates fails", async () => {
        const stocks = useStocksStore();
        const runtime = useRuntimeStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];

        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "US123", min: "50", rate: "150", max: "250", cur: "EUR"}],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([
            {key: 1, value: {gm: 1738944000000, qf: 1738944000000}}
        ]);
        stocksUpdateDates.mockRejectedValueOnce(new Error("db down"));

        const {loadOnlineData} = useOnlineStockData(t);
        await expect(loadOnlineData(1)).resolves.toBeUndefined();

        // The dates are already correct in memory for this session; a failed
        // persist must not break the price refresh or the freshness marker.
        expect(stocks.items[0].mValue).toBe(150);
        expect(runtime.loadedStocksAt.has(1)).toBe(true);
    });

    it("loadOnlineData converts USD values using runtime.curUsd", async () => {
        const stocks = useStocksStore();
        const runtime = useRuntimeStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        runtime.curUsd = 1.1;
        runtime.curEur = 1.1;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];

        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "US123", min: "110", rate: "110", max: "110", cur: "USD"}],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1);

        // de-DE → EUR. USD is treated as "not EUR" so divisor uses runtime.curUsd.
        expect(stocks.items[0].mValue).toBeCloseTo(100, 5);
    });

    describe("while the exchange rates are still loading", () => {
        const loadUsdQuote = (signal?: AbortSignal) => {
            const settings = useSettingsStore();
            settings.activeAccountId = 1;
            settings.stocksPerPage = 10;
            useRuntimeStore().isExternalDataPending = true;
            useStocksStore().items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];
            fetchMinRateMaxData.mockResolvedValue({
                data: [{id: 1, isin: "US123", min: "110", rate: "110", max: "110", cur: "USD"}],
                failedIsins: []
            });
            fetchDateData.mockResolvedValue([]);
            return useOnlineStockData(t).loadOnlineData(1, {signal});
        };
        const settle = () => new Promise((resolve) => setTimeout(resolve));

        it("shows no unconverted price, and converts once they are there", async () => {
            const load = loadUsdQuote();
            await settle();
            expect(fetchMinRateMaxData).toHaveBeenCalledTimes(1);
            expect(useStocksStore().items[0].mValue).toBe(0);

            const runtime = useRuntimeStore();
            runtime.curUsd = 1.1;
            runtime.isExternalDataPending = false;
            await load;

            expect(useStocksStore().items[0].mValue).toBeCloseTo(100, 5);
        });

        it("waits for a refresh of the rates too", async () => {
            const load = loadUsdQuote();
            const runtime = useRuntimeStore();
            runtime.areRatesPending = true;
            runtime.isExternalDataPending = false;
            await settle();
            expect(useStocksStore().items[0].mValue).toBe(0);
            expect(feedbackInfo).not.toHaveBeenCalled();

            runtime.curUsd = 1.1;
            runtime.areRatesPending = false;
            await load;

            expect(useStocksStore().items[0].mValue).toBeCloseTo(100, 5);
        });

        it("stops waiting when it is aborted, and writes nothing", async () => {
            const controller = new AbortController();
            const load = loadUsdQuote(controller.signal);
            await settle();

            controller.abort();

            await expect(load).rejects.toMatchObject({name: "AbortError"});
            expect(useStocksStore().items[0].mValue).toBe(0);
        });
    });

    it.each([
        {account: "EUR", quote: "USD"},
        {account: "USD", quote: "EUR"}
    ])("keeps the previous prices of a $quote quote without a rate to $account, and names the company", async ({account, quote}) => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();
        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        useAccountsStore().items = [{
            cID: 1, cSwift: "S", cIban: "I", cLogoUrl: "", cWithDepot: true, cCurrency: account
        }];
        const runtime = useRuntimeStore();
        runtime.curUsd = account === "USD" ? 1 : 0;
        runtime.curEur = account === "EUR" ? 1 : 0;
        stocks.items = [
            createSampleStock({cID: 1, cISIN: "XX1", cCompany: "Foreign", mMin: 5, mValue: 6, mMax: 7}),
            createSampleStock({cID: 2, cISIN: "XX2", cCompany: "Own", mValue: 0})
        ];
        fetchMinRateMaxData.mockResolvedValue({
            data: [
                {id: 1, isin: "XX1", min: "150", rate: "150", max: "150", cur: quote},
                {id: 2, isin: "XX2", min: "80", rate: "80", max: "80", cur: account}
            ],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([]);

        await useOnlineStockData(t).loadOnlineData(1);

        expect(stocks.getById(1)).toMatchObject({mMin: 5, mValue: 6, mMax: 7});
        expect(stocks.getById(2)?.mValue).toBe(80);
        expect(feedbackInfo).toHaveBeenCalledTimes(1);
    });

    it("asks for a missing USD rate again with the next load", async () => {
        const settings = useSettingsStore();
        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        const stocks = useStocksStore();
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];
        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "US123", min: "110", rate: "110", max: "110", cur: "USD"}],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([]);
        const {loadOnlineData} = useOnlineStockData(t);

        fetchExchangesData.mockResolvedValueOnce([]);
        await loadOnlineData(1);
        expect(stocks.items[0].mValue).toBe(0);

        fetchExchangesData.mockResolvedValueOnce([{key: "EURUSD", value: 1.1}]);
        await loadOnlineData(1);
        expect(fetchExchangesData).toHaveBeenLastCalledWith(["EURUSD"], expect.anything());
        expect(stocks.items[0].mValue).toBeCloseTo(100, 5);
    });

    // Only USD and EUR had a divisor: a CAD or GBP quote was shown as if it
    // were already in the account's currency.
    it("loadOnlineData converts other quote currencies with a fetched account-currency rate", async () => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [
            createSampleStock({cID: 1, cISIN: "CA123", mValue: 0}),
            createSampleStock({cID: 2, cISIN: "GB123", mValue: 0}),
            createSampleStock({cID: 3, cISIN: "XX123", cCompany: "Nordic", mMin: 5, mValue: 6, mMax: 7})
        ];

        fetchMinRateMaxData.mockResolvedValue({
            data: [
                {id: 1, isin: "CA123", min: "150", rate: "150", max: "150", cur: "CAD"},
                {id: 2, isin: "GB123", min: "80", rate: "80", max: "80", cur: "GBP"},
                {id: 3, isin: "XX123", min: "70", rate: "70", max: "70", cur: "NOK"}
            ],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([]);
        // NOK is not quoted: 70 NOK must not show as 70 EUR, nor fail the load.
        fetchExchangesData.mockResolvedValueOnce([{key: "EURCAD", value: 1.5}, {key: "EURGBP", value: 0.8}]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1);

        expect(fetchExchangesData).toHaveBeenCalledWith(["EURCAD", "EURGBP", "EURNOK"], expect.anything());
        const byId = (id: number) => stocks.items.find((s) => s.cID === id);
        expect(byId(1)?.mValue).toBeCloseTo(100, 5);
        expect(byId(2)?.mValue).toBeCloseTo(100, 5);
        expect(byId(3)).toMatchObject({mMin: 5, mValue: 6, mMax: 7});
        expect(feedbackInfo).toHaveBeenCalledTimes(1);
        expect(feedbackInfo).toHaveBeenCalledWith(
            "composables.useOnlineStockData.title",
            'composables.useOnlineStockData.messages.rateMissing {"names":"Nordic"}',
            {duration: null}
        );
    });

    it("loadOnlineData names the companies whose quote was taken as euros for want of a known currency", async () => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();
        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [
            createSampleStock({cID: 1, cISIN: "GB123", cCompany: "Pence Ltd", mValue: 0}),
            createSampleStock({cID: 2, cISIN: "DE123", cCompany: "Euro AG", mValue: 0})
        ];
        fetchMinRateMaxData.mockResolvedValue({
            data: [
                {id: 1, isin: "", min: "2400", rate: "2500", max: "2600", cur: "EUR", isCurrencyAssumed: true},
                {id: 2, isin: "", min: "90", rate: "100", max: "110", cur: "EUR"}
            ],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([]);

        await useOnlineStockData(t).loadOnlineData(1);

        expect(stocks.items.map((s) => s.mValue)).toEqual([2500, 100]);
        expect(feedbackInfo).toHaveBeenCalledTimes(1);
        expect(feedbackInfo).toHaveBeenCalledWith(
            "composables.useOnlineStockData.title",
            'composables.useOnlineStockData.messages.currencyAssumed {"names":"Pence Ltd"}',
            {duration: null}
        );
    });

    // fetchExchangesData returns [] on abort instead of throwing, so an abort
    // during the extra rate fetch used to write the GBP quote unconverted
    // over the converted value already shown.
    it("loadOnlineData throws AbortError and writes nothing when aborted during the extra rate fetch", async () => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();
        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "GB123", mValue: 100})];
        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "GB123", min: "80", rate: "80", max: "80", cur: "GBP"}],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([]);
        const controller = new AbortController();
        fetchExchangesData.mockImplementationOnce(async () => {
            controller.abort();
            return [];
        });

        await expect(useOnlineStockData(t).loadOnlineData(1, {signal: controller.signal}))
            .rejects.toMatchObject({name: "AbortError"});
        expect(stocks.items[0].mValue).toBe(100);
    });

    it("loadOnlineData fetches no extra rate when every quote is in USD, EUR or the account currency", async () => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        useRuntimeStore().curUsd = 1.1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];
        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "US123", min: "1", rate: "1", max: "1", cur: "USD"}],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([]);

        await useOnlineStockData(t).loadOnlineData(1);

        expect(fetchExchangesData).not.toHaveBeenCalled();
    });

    it("discards a stale response when a newer overlapping call for the same stock already wrote fresher data", async () => {
        // Simulates two independent callers (e.g. per-row quote update and
        // header-bar refresh-all) racing on the same page: the older, slower
        // request must not clobber the newer, already-applied result.
        const stocks = useStocksStore();
        const runtime = useRuntimeStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];

        let resolveStaleFetch: (value: unknown) => void = () => undefined;
        const staleFetch = new Promise((resolve) => {
            resolveStaleFetch = resolve;
        });

        fetchMinRateMaxData
            .mockImplementationOnce(() => staleFetch)
            .mockResolvedValueOnce({
                data: [{id: 1, isin: "US123", min: "50", rate: "200", max: "250", cur: "EUR"}],
                failedIsins: []
            });
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);

        const olderCall = loadOnlineData(1);
        const newerCall = loadOnlineData(1);
        await newerCall;

        expect(stocks.items[0].mValue).toBe(200);

        resolveStaleFetch({
            data: [{id: 1, isin: "US123", min: "10", rate: "100", max: "110", cur: "EUR"}],
            failedIsins: []
        });
        await olderCall;

        expect(stocks.items[0].mValue).toBe(200);
        expect(runtime.loadedStocksAt.has(1)).toBe(true);
    });

    it("discards a stale response when a newer call lands while the failed-ISIN alert is still awaiting", async () => {
        // The generation check runs once before the fetches, but a second check must
        // also run after the `feedbackInfo` await triggered by a partial fetch
        // failure. Otherwise, a newer overlapping call that finishes during that
        // await gets clobbered by the older call resuming afterward.
        const stocks = useStocksStore();
        const runtime = useRuntimeStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];

        let resolveAlert: () => void = () => undefined;
        const alertPromise = new Promise<void>((resolve) => {
            resolveAlert = resolve;
        });
        const {useAdapters} = await import("@/adapters/context");
        const {alertAdapter} = useAdapters();
        vi.mocked(alertAdapter.feedbackInfo).mockImplementationOnce(() => alertPromise);

        fetchMinRateMaxData
            .mockResolvedValueOnce({
                data: [{id: 1, isin: "US123", min: "10", rate: "100", max: "110", cur: "EUR"}],
                failedIsins: ["US123"]
            })
            .mockResolvedValueOnce({
                data: [{id: 1, isin: "US123", min: "50", rate: "200", max: "250", cur: "EUR"}],
                failedIsins: []
            });
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);

        const olderCall = loadOnlineData(1);
        // Let the older call's fetch resolve and reach the (still-pending) alert await.
        await Promise.resolve();
        await Promise.resolve();

        const newerCall = loadOnlineData(1);
        await newerCall;
        expect(stocks.items[0].mValue).toBe(200);

        resolveAlert();
        await olderCall;

        expect(stocks.items[0].mValue).toBe(200);
        expect(runtime.loadedStocksAt.has(1)).toBe(true);
    });

    it("still writes date data for a stock whose price fetch failed", async () => {
        // Price and date data come from two independent fetches; a null price
        // entry for one stock must not discard that stock's own date data.
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];

        fetchMinRateMaxData.mockResolvedValue({
            data: [null],
            failedIsins: ["US123"]
        });
        fetchDateData.mockResolvedValue([
            {key: 1, value: {gm: 1738944000000, qf: 1738944000000}}
        ]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1);

        const updated = stocks.items[0];
        expect(updated.mValue).toBe(0);
        expect(updated.cMeetingDay).not.toBe(DATE.ISO);
        expect(updated.cQuarterDay).not.toBe(DATE.ISO);
    });

    it("refreshOnlineData reloads even a stock still marked fresh", async () => {
        const stocks = useStocksStore();
        const runtime = useRuntimeStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", mValue: 0})];
        runtime.markStocksLoaded([1]);

        fetchMinRateMaxData.mockResolvedValue({data: [], failedIsins: []});
        fetchDateData.mockResolvedValue([]);

        const {refreshOnlineData} = useOnlineStockData(t);
        await refreshOnlineData(1);

        expect(runtime.loadedStocksAt.has(1)).toBe(true);
        expect(fetchMinRateMaxData).toHaveBeenCalled();
    });

    it("a newer call supersedes an older one only for the stocks both cover", async () => {
        // F10: the holding sweep fetches the DEFAULT-order page while the
        // visible-row refresh fetches the table's SORTED page under the same
        // page number. With a page-keyed claim the visible refresh discarded
        // the sweep's whole result, so stocks only the sweep covered (2 here)
        // got no quote at all.
        const stocks = useStocksStore();
        const runtime = useRuntimeStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [
            createSampleStock({cID: 1, cISIN: "DE001", mValue: 0}),
            createSampleStock({cID: 2, cISIN: "DE002", mValue: 0}),
            createSampleStock({cID: 3, cISIN: "DE003", mValue: 0})
        ];

        let resolveSweepFetch: (value: unknown) => void = () => undefined;
        const sweepFetch = new Promise((resolve) => {
            resolveSweepFetch = resolve;
        });
        fetchMinRateMaxData
            .mockImplementationOnce(() => sweepFetch)
            .mockResolvedValueOnce({
                data: [
                    {id: 1, isin: "DE001", min: "1", rate: "11", max: "1", cur: "EUR"},
                    {id: 3, isin: "DE003", min: "3", rate: "33", max: "3", cur: "EUR"}
                ],
                failedIsins: []
            });
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);

        const sweep = loadOnlineData(1, {stockIds: [1, 2]});
        await loadOnlineData(1, {stockIds: [1, 3]});

        resolveSweepFetch({
            data: [
                {id: 1, isin: "DE001", min: "0", rate: "10", max: "0", cur: "EUR"},
                {id: 2, isin: "DE002", min: "2", rate: "22", max: "2", cur: "EUR"}
            ],
            failedIsins: []
        });
        await sweep;

        const value = (id: number) => stocks.items.find((s) => s.cID === id)?.mValue;
        expect(value(1)).toBe(11); // the newer call's quote is kept
        expect(value(2)).toBe(22); // the sweep still delivers what only it covered
        expect(value(3)).toBe(33);
        expect([...runtime.loadedStocksAt.keys()].sort()).toEqual([1, 2, 3]);
    });

    it("fetches the explicitly supplied stockIds instead of a positional page slice", async () => {
        // `cCompany` and `mPortfolio` are sortable headers, so Vuetify paginates
        // its OWN sorted view — a positional slice of portfolio.active stops
        // matching what the user sees the moment they sort, and quotes were
        // fetched for rows nobody was looking at. CompanyContent now passes the
        // ids it actually rendered.
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 2;
        stocks.items = [
            createSampleStock({cID: 1, cISIN: "US001", cSymbol: "A"}),
            createSampleStock({cID: 2, cISIN: "US002", cSymbol: "B"}),
            createSampleStock({cID: 3, cISIN: "US003", cSymbol: "C"})
        ];

        fetchMinRateMaxData.mockResolvedValue({data: [], failedIsins: []});
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);
        // Page 1's positional slice would be [1, 2]; ask for [3, 1] instead.
        await loadOnlineData(1, {stockIds: [3, 1]});

        const requested = fetchMinRateMaxData.mock.calls[0][0] as { id: number }[];
        expect(requested.map((entry) => entry.id)).toEqual([3, 1]);
    });

    it("does not mark anything loaded when the supplied stockIds resolve to no stocks", async () => {
        // The failure mode this guards: CompanyContent read `cID` off Vuetify's
        // DataTableItem wrappers, so every id arrived as `undefined`. Nothing
        // resolved, nothing was fetched, nothing was written — and the page was
        // still marked loaded, so the freshness marker then suppressed the next
        // attempt for a minute while the price columns stayed blank.
        const stocks = useStocksStore();
        const runtime = useRuntimeStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 2;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US001"})];

        fetchMinRateMaxData.mockResolvedValue({data: [], failedIsins: []});
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1, {stockIds: [undefined as unknown as number, 999]});

        expect(fetchMinRateMaxData).not.toHaveBeenCalled();
        expect(runtime.loadedStocksAt.has(1)).toBe(false);
    });

    it("falls back to the positional page slice when no stockIds are supplied", async () => {
        // refreshAllOnlineData sweeps every page and must keep working this way.
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 2;
        stocks.items = [
            createSampleStock({cID: 1, cISIN: "US001", cSymbol: "A"}),
            createSampleStock({cID: 2, cISIN: "US002", cSymbol: "B"}),
            createSampleStock({cID: 3, cISIN: "US003", cSymbol: "C"})
        ];

        fetchMinRateMaxData.mockResolvedValue({data: [], failedIsins: []});
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(2);

        const requested = fetchMinRateMaxData.mock.calls[0][0] as { id: number }[];
        expect(requested.map((entry) => entry.id)).toEqual([3]);
    });

    it("survives a malformed stock date instead of aborting the whole page's refresh", async () => {
        // utcDate() THROWS on a non-empty, non-ISO string. Nothing constrains
        // these columns to ISO (validateStock only trims them, validateDataIntegrity
        // ignores stock dates, and getAccountRecords returns raw IndexedDB rows). So
        // an imported/hand-edited backup used to kill the page's quote load outright
        // on the FIRST stock, before a single fetch was issued.
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", cMeetingDay: "15.03.2024", mValue: 0})];

        fetchMinRateMaxData.mockResolvedValue({
            data: [{id: 1, isin: "US123", min: "50", rate: "150", max: "250", cur: "EUR"}],
            failedIsins: []
        });
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);
        await expect(loadOnlineData(1)).resolves.toBeUndefined();

        expect(fetchMinRateMaxData).toHaveBeenCalled();
        expect(stocks.items[0].mValue).toBe(150);
    });

    it("asks for no dates when the quote service is deactivated", async () => {
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        settings.service = "none";
        // Due by its dates, so only the service setting can stop the lookup.
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", cAskDates: ""})];

        fetchMinRateMaxData.mockResolvedValue({data: [], failedIsins: []});
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1);

        expect(fetchDateData).toHaveBeenCalledWith([], expect.anything());
        expect(stocksUpdateDates).not.toHaveBeenCalled();
    });

    it("treats a blank cAskDates as due rather than never re-fetching that stock's dates", async () => {
        // utcDate("") yields an Invalid Date, and a NaN comparison is always
        // false - so the stock was silently excluded from the date lookup for good.
        const stocks = useStocksStore();
        const settings = useSettingsStore();

        settings.activeAccountId = 1;
        settings.stocksPerPage = 10;
        stocks.items = [createSampleStock({cID: 1, cISIN: "US123", cAskDates: ""})];

        fetchMinRateMaxData.mockResolvedValue({data: [], failedIsins: []});
        fetchDateData.mockResolvedValue([]);

        const {loadOnlineData} = useOnlineStockData(t);
        await loadOnlineData(1);

        expect(fetchDateData).toHaveBeenCalledWith(
            [{key: 1, value: "US123"}],
            expect.anything()
        );
    });

    // A blank cISIN used to go into the request list anyway, so
    // fetchMinRateMaxData built `service.QUOTE + ""` -- the provider's search
    // endpoint with an empty query -- fetched it, failed to parse a rate, and
    // threw. The ISIN landed in failedIsins, which raises a NON-DISMISSING
    // alert naming the company, on every refresh of that page, forever.
    // Reachable only via backup import: isinRules requires an ISIN on the add
    // form, but validateStock normalizes a missing cISIN to "".
    describe("stocks with no ISIN", () => {
        it("are not included in the quote or date requests", async () => {
            const stocks = useStocksStore();
            const settings = useSettingsStore();

            settings.activeAccountId = 1;
            settings.stocksPerPage = 10;
            stocks.items = [
                createSampleStock({cID: 1, cISIN: "US123"}),
                createSampleStock({cID: 2, cISIN: "", cCompany: "Imported Inc"}),
                createSampleStock({cID: 3, cISIN: "   ", cCompany: "Whitespace Inc"})
            ];

            fetchMinRateMaxData.mockResolvedValue({
                data: [{id: 1, isin: "US123", min: "50", rate: "150", max: "250", cur: "EUR"}],
                failedIsins: []
            });
            fetchDateData.mockResolvedValue([]);

            const {loadOnlineData} = useOnlineStockData(t);
            await loadOnlineData(1);

            expect(fetchMinRateMaxData).toHaveBeenCalledWith(
                [expect.objectContaining({id: 1, isin: "US123"})],
                expect.anything(),
                expect.anything()
            );
            expect(fetchDateData).toHaveBeenCalledWith(
                [{key: 1, value: "US123"}],
                expect.anything()
            );
        });

        it("do not shift the positional mapping of quotes onto other stocks", async () => {
            // THE TRAP in this fix: minRateMaxResponse.data[i] is indexed
            // positionally against the request list, so the write-back loop has
            // to iterate the same filtered array. Putting the blank-ISIN stock
            // FIRST is what catches an off-by-one -- if the loop still walked
            // the unfiltered page, stock 2's quote would land on stock 1.
            const stocks = useStocksStore();
            const settings = useSettingsStore();

            settings.activeAccountId = 1;
            settings.stocksPerPage = 10;
            stocks.items = [
                createSampleStock({cID: 1, cISIN: "", cCompany: "No ISIN", mValue: 0}),
                createSampleStock({cID: 2, cISIN: "US222", cCompany: "Real", mValue: 0})
            ];

            fetchMinRateMaxData.mockResolvedValue({
                data: [{id: 2, isin: "US222", min: "10", rate: "222", max: "30", cur: "EUR"}],
                failedIsins: []
            });
            fetchDateData.mockResolvedValue([]);

            const {loadOnlineData} = useOnlineStockData(t);
            await loadOnlineData(1);

            expect(stocks.items.find((s) => s.cID === 2)?.mValue).toBe(222);
            expect(stocks.items.find((s) => s.cID === 1)?.mValue).toBe(0);
        });

        it("mark the stocks loaded and fetch nothing when no stock on it has an ISIN", async () => {
            const stocks = useStocksStore();
            const runtime = useRuntimeStore();
            const settings = useSettingsStore();

            settings.activeAccountId = 1;
            settings.stocksPerPage = 10;
            stocks.items = [createSampleStock({cID: 1, cISIN: ""})];

            const {loadOnlineData} = useOnlineStockData(t);
            await loadOnlineData(1);

            expect(fetchMinRateMaxData).not.toHaveBeenCalled();
            expect(fetchDateData).not.toHaveBeenCalled();
            // Marked, unlike the "requested ids resolved to nothing" bail-out:
            // retrying in a minute would find the same nothing.
            expect(runtime.loadedStocksAt.has(1)).toBe(true);
        });
    });
});
