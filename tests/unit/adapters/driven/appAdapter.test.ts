/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {createAppAdapter} from "@/adapters/driven/appAdapter";
import type {AppStores} from "@/adapters/driven/appAdapter";
import {BROWSER_STORAGE, CACHE_POLICY, ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";

function createStores(overrides: {
    settings?: Partial<AppStores["settings"]>;
    accounts?: AppStores["records"]["accounts"]["items"];
} = {}): AppStores {
    return {
        records: {
            init: vi.fn().mockResolvedValue(undefined),
            // fetchExternalData reads this to resolve the display currency, which decides
            // which FX pairs it asks for. Defaults to a EUR account so the
            // existing expectations (base pair "EURUSD") still describe the
            // same scenario they did when the currency came from the locale.
            accounts: {items: overrides.accounts ?? [{cID: 1, cCurrency: "EUR"}]}
        },
        settings: {
            init: vi.fn(),
            activeAccountId: 1,
            exchanges: ["EURUSD"],
            service: "wstreet",
            currency: "EUR",
            ...overrides.settings
        },
        runtime: {
            curUsd: 0,
            curEur: 0,
            baseRatesOk: true,
            baseRatesFallback: null as {source: "ecb" | "saved"; asOf: number} | null,
            infoExchanges: new Map<string, number>(),
            infoIndexes: new Map<string, number>(),
            infoMaterials: new Map<string, number>(),
            clearStocksPages: vi.fn()
        }
    };
}

describe("appAdapter", () => {
    let mockGetStorage: ReturnType<typeof vi.fn>;
    let mockSetStorage: ReturnType<typeof vi.fn>;
    let storageAdapterDep: ReturnType<typeof vi.fn>;
    let browserAdapterDep: { getUserLocale: ReturnType<typeof vi.fn> };
    let databaseAdapterDep: {
        connect: ReturnType<typeof vi.fn>;
        getAccountRecords: ReturnType<typeof vi.fn>;
        isConnected: ReturnType<typeof vi.fn>;
    };
    let fetchAdapterDep: {
        fetchExchangesData: ReturnType<typeof vi.fn>;
        fetchEcbExchangeRates: ReturnType<typeof vi.fn>;
        fetchIndexData: ReturnType<typeof vi.fn>;
        fetchMaterialData: ReturnType<typeof vi.fn>;
    };
    let adapter: ReturnType<typeof createAppAdapter>;

    beforeEach(() => {
        mockGetStorage = vi.fn().mockResolvedValue({});
        mockSetStorage = vi.fn().mockResolvedValue(undefined);
        storageAdapterDep = vi.fn(() => ({getStorage: mockGetStorage, setStorage: mockSetStorage}));
        browserAdapterDep = {getUserLocale: vi.fn().mockReturnValue("de-DE")};
        databaseAdapterDep = {
            connect: vi.fn().mockResolvedValue(undefined),
            getAccountRecords: vi.fn().mockResolvedValue({
                accountsDB: [],
                bookingsDB: [],
                bookingTypesDB: [],
                stocksDB: []
            }),
            isConnected: vi.fn().mockReturnValue(true)
        };
        fetchAdapterDep = {
            // Keyed on the requested codes, so the same pair always yields the
            // same rate. The previous mock returned EURUSD as 1.1 to the base
            // call and 1.05 to the info call — two different rates for one
            // currency pair, which was only observable because the two calls
            // issued the SAME request twice. That duplication is now removed,
            // so a per-call mock would encode behavior the code no longer has.
            fetchExchangesData: vi.fn(async (codes: string[]) =>
                codes.map((key) => ({key, value: key === "EURUSD" ? 1.1 : 1.0}))
            ),
            // The ECB fallback is unreachable unless a test says otherwise.
            fetchEcbExchangeRates: vi.fn().mockRejectedValue(new Error("offline")),
            fetchIndexData: vi.fn().mockResolvedValue([{key: "dax", value: 15000}]),
            fetchMaterialData: vi.fn().mockResolvedValue([{key: "au", value: 2000}])
        };

        adapter = createAppAdapter({
            storageAdapter: storageAdapterDep as any,
            databaseAdapter: databaseAdapterDep as any,
            fetchAdapter: fetchAdapterDep as any
        });
    });

    /** The whole start as AppIndex runs it: the local data, then the external data. */
    async function start(stores: ReturnType<typeof createStores>, translations: Record<string, string>, signal?: AbortSignal) {
        const status = await adapter.initializeApp(stores as any, translations, signal);
        return {...status, fetch: await adapter.fetchExternalData(stores as any, signal)};
    }

    it("reads the local data without waiting for the network", async () => {
        const never = () => new Promise<never>(() => undefined);
        fetchAdapterDep.fetchExchangesData.mockImplementation(never);
        fetchAdapterDep.fetchIndexData.mockImplementation(never);

        expect(await adapter.initializeApp(createStores() as any, {})).toEqual({storage: "ok", db: "ok"});
        expect(fetchAdapterDep.fetchExchangesData).not.toHaveBeenCalled();
    });

    it("runs all three phases successfully and populates runtime market data", async () => {
        const stores = createStores();

        const status = await start(stores, {});

        expect(status).toEqual({
            storage: "ok",
            db: "ok",
            fetch: {exchanges: true, indexes: true, materials: true}
        });
        expect(stores.settings.init).toHaveBeenCalledWith({});
        expect(databaseAdapterDep.connect).toHaveBeenCalled();
        expect(databaseAdapterDep.getAccountRecords).toHaveBeenCalledWith(1);
        expect(stores.records.init).toHaveBeenCalled();
        expect(stores.runtime.curUsd).toBe(1.1);
        // Seeded directly, not fetched: for a de-DE install the "EUR base pair"
        // is EUREUR, a currency against itself, whose rate is always 1.
        expect(stores.runtime.curEur).toBe(1.0);
        expect(stores.runtime.infoExchanges.get("EURUSD")).toBe(1.1);
        expect(stores.runtime.infoIndexes.get("dax")).toBe(15000);
        expect(stores.runtime.infoMaterials.get("au")).toBe(2000);
    });

    describe("when the stored active account does not exist", () => {
        const withAccounts = (...ids: number[]) => ({
            accountsDB: ids.map((cID) => ({cID})), bookingsDB: [], bookingTypesDB: [], stocksDB: []
        });

        it("switches to the first account, saves that and loads its records", async () => {
            const stores = createStores({settings: {activeAccountId: 9}});
            const own = {...withAccounts(3, 4), bookingsDB: [{cID: 1}]};
            databaseAdapterDep.getAccountRecords.mockImplementation(
                async (id: number) => id === 3 ? own : withAccounts(3, 4)
            );

            await start(stores, {});

            expect(stores.settings.activeAccountId).toBe(3);
            expect(mockSetStorage).toHaveBeenCalledWith(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, 3);
            expect(stores.records.init).toHaveBeenCalledTimes(1);
            expect(stores.records.init).toHaveBeenCalledWith(own, {});
        });

        it("still starts when saving the new id fails", async () => {
            const stores = createStores({settings: {activeAccountId: 9}});
            databaseAdapterDep.getAccountRecords.mockResolvedValue(withAccounts(3));
            mockSetStorage.mockRejectedValue(new Error("quota"));

            const status = await start(stores, {});

            expect(status.db).toBe("ok");
            expect(stores.settings.activeAccountId).toBe(3);
        });

        it("leaves an existing account and an empty database alone", async () => {
            for (const accounts of [withAccounts(3, 9), withAccounts()]) {
                const stores = createStores({settings: {activeAccountId: 9}});
                databaseAdapterDep.getAccountRecords.mockResolvedValue(accounts);

                await start(stores, {});

                expect(stores.settings.activeAccountId).toBe(9);
            }
            expect(mockSetStorage).not.toHaveBeenCalledWith(
                BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, expect.anything()
            );
        });
    });

    it("does not request the self-pair or re-request a configured base pair", async () => {
        // settings.exchanges defaults to ["EURUSD"], which for a de-DE install
        // IS the base USD pair — so the base and info calls used to request the
        // same URL, concurrently and without any in-flight cache sharing.
        return start(createStores(), {}).then(() => {
            const calls = fetchAdapterDep.fetchExchangesData.mock.calls;
            expect(calls).toHaveLength(2);

            // Base list: EURUSD only. EUREUR (the self-pair) is gone.
            expect(calls[0][0]).toEqual(["EURUSD"]);
            // Info list: empty, because its only entry is already covered above.
            expect(calls[1][0]).toEqual([]);
        });
    });

    it("still fetches configured exchanges that the base pair does not cover", async () => {
        const stores = createStores({settings: {exchanges: ["EURUSD", "EURGBP"]}});

        await start(stores, {});

        const calls = fetchAdapterDep.fetchExchangesData.mock.calls;
        expect(calls[0][0]).toEqual(["EURUSD"]);
        expect(calls[1][0]).toEqual(["EURGBP"]);

        // The de-duplicated pair still reaches infoExchanges, copied from the
        // base result, so InfoBar does not render it blank.
        expect(stores.runtime.infoExchanges.get("EURUSD")).toBe(1.1);
        expect(stores.runtime.infoExchanges.get("EURGBP")).toBe(1.0);
    });

    it("getStatus() reports exchanges as degraded when the base rate failed but another pair arrived", async () => {
        // The EURUSD page fails (fetchExchangesData returns [] for it), EURCHF
        // succeeds. There is no rate for USD quotes; the banner must say so even
        // though infoExchanges is not empty.
        fetchAdapterDep.fetchExchangesData.mockImplementation(async (codes: string[]) =>
            codes.filter((key) => key !== "EURUSD").map((key) => ({key, value: 0.95})));
        const stores = createStores({settings: {exchanges: ["EURUSD", "EURCHF"]}});

        await start(stores, {});

        expect(stores.runtime.curUsd).toBe(0);
        expect(stores.runtime.infoExchanges.size).toBe(1);
        expect(adapter.getStatus(stores).fetch.exchanges).toBe(false);

        // A later refresh that delivers the base rate clears it again.
        fetchAdapterDep.fetchExchangesData.mockImplementation(async (codes: string[]) =>
            codes.map((key) => ({key, value: 1.1})));
        await adapter.refreshExchangeRates(stores);
        expect(stores.runtime.curUsd).toBe(1.1);
        expect(adapter.getStatus(stores).fetch.exchanges).toBe(true);
    });

    // An info list the user configured empty has nothing to fetch; its empty
    // runtime map used to raise the "data unavailable" banner on every boot.
    it("getStatus() treats an info list configured empty as ok, not degraded", async () => {
        const stores = createStores({settings: {exchanges: [], indexes: [], materials: []}});

        await start(stores, {});

        expect(stores.runtime.infoExchanges.size).toBe(0);
        expect(stores.runtime.baseRatesOk).toBe(true);
        expect(adapter.getStatus(stores).fetch).toEqual({exchanges: true, indexes: true, materials: true});
    });

    it("getStatus() still reports a configured-but-empty info list as degraded", () => {
        const stores = createStores({settings: {exchanges: ["EURUSD"], indexes: ["DAX"], materials: ["au"]}});
        stores.runtime.baseRatesOk = true;

        expect(adapter.getStatus(stores).fetch).toEqual({exchanges: false, indexes: false, materials: false});
    });

    it("throws when storage initialization fails and never reaches the database phase", async () => {
        mockGetStorage.mockRejectedValueOnce(new Error("storage unavailable"));
        const stores = createStores();

        await expect(start(stores, {})).rejects.toThrow();
        expect(databaseAdapterDep.connect).not.toHaveBeenCalled();
    });

    it("throws when database connect fails and never reaches the external-fetch phase", async () => {
        databaseAdapterDep.connect.mockRejectedValueOnce(new Error("db down"));
        const stores = createStores();

        await expect(start(stores, {})).rejects.toThrow();
        expect(fetchAdapterDep.fetchExchangesData).not.toHaveBeenCalled();
    });

    // Not wrapped into the generic APP.DB error: AppIndex needs the code to
    // replace its Retry button with an explanation.
    it.each([
        ["newer", ERROR_DEFINITIONS.SERVICES.DATABASE.NEWER_VERSION.CODE],
        ["too old", ERROR_DEFINITIONS.SERVICES.DATABASE.OLDER_VERSION.CODE]
    ])("passes a %s-database error through unwrapped", async (_kind, code) => {
        databaseAdapterDep.connect.mockRejectedValueOnce(appError(code, ERROR_CATEGORY.DATABASE, false));

        await expect(start(createStores(), {})).rejects.toMatchObject({code});
    });

    // The "no currency could be derived" case is gone along with the derivation.
    // Currency is no longer parsed out of the UI locale (which could fail to map,
    // and which was the wrong input anyway) — it is the active account's
    // `cCurrency`, with the app-level default as a fallback, so it always
    // resolves. These two tests pin the replacement behaviour.
    it("fetches the FX pairs for the ACTIVE ACCOUNT's currency, not the browser locale's", async () => {
        // An English-language browser holding a USD account. Under the old
        // locale-derived rule these agreed by accident; the interesting case is
        // that the ACCOUNT is what decides, so make the locale disagree with it.
        browserAdapterDep.getUserLocale.mockReturnValue("de-DE");
        const stores = createStores({
            accounts: [{cID: 1, cCurrency: "USD"}],
            settings: {currency: "EUR"}
        });

        await start(stores, {});

        const calls = fetchAdapterDep.fetchExchangesData.mock.calls;
        // Base list is USD-relative: USDUSD is the self-pair and dropped, so only
        // USDEUR is requested, and curUsd is seeded to 1 rather than fetched.
        expect(calls[0][0]).toEqual(["USDEUR"]);
        expect(stores.runtime.curUsd).toBe(1);
    });

    it("falls back to the app-level default currency when no account is active", async () => {
        const stores = createStores({
            accounts: [],
            settings: {activeAccountId: -1, currency: "USD"}
        });

        await start(stores, {});

        expect(fetchAdapterDep.fetchExchangesData.mock.calls[0][0]).toEqual(["USDEUR"]);
    });

    // `curUsd`/`curEur` are the divisors every quote is converted by, and they
    // used to have exactly one writer: fetchExternalData, then part of
    // initializeApp, which runs once at mount. The pairs it fetches come from
    // the currency active AT BOOT and the self-pair is seeded to 1 — so
    // switching to an account with the other cCurrency left one divisor a stale
    // rate and the other a 1 that was no longer correct, and a EUR-quoted stock
    // displayed its EUR price verbatim as USD (or the mirror image), silently.
    // W8: a failed base-rate fetch used to leave the divisor at 1, showing
    // every quote in that currency unconverted.
    describe("remembered FX rates", () => {
        const DAY = 24 * 60 * 60 * 1000;
        const failEurUsd = () => fetchAdapterDep.fetchExchangesData.mockImplementation(async (codes: string[]) =>
            codes.filter((key) => key !== "EURUSD").map((key) => ({key, value: 0.95})));

        it("saves each successfully fetched base rate with its fetch time", async () => {
            const before = Date.now();
            await start(createStores(), {});

            expect(mockSetStorage).toHaveBeenCalledTimes(1);
            const [key, saved] = mockSetStorage.mock.calls[0];
            expect(key).toBe(BROWSER_STORAGE.LAST_FX_RATES.key);
            expect(saved.EURUSD.rate).toBe(1.1);
            expect(saved.EURUSD.at).toBeGreaterThanOrEqual(before);
        });

        it("uses a stored rate for a failed pair and reports its date", async () => {
            const at = Date.now() - DAY;
            mockGetStorage.mockResolvedValue({[BROWSER_STORAGE.LAST_FX_RATES.key]: {EURUSD: {rate: 1.08, at}}});
            failEurUsd();
            const stores = createStores();

            await start(stores, {});

            expect(stores.runtime.curUsd).toBe(1.08);
            // Shown in the InfoBar too, as the ECB fallback is.
            expect(stores.runtime.infoExchanges.get("EURUSD")).toBe(1.08);
            expect(stores.runtime.baseRatesFallback).toEqual({source: "saved", asOf: at});
            // Still a failed fetch: the banner reports it, with the date.
            expect(stores.runtime.baseRatesOk).toBe(false);
            expect(adapter.getStatus(stores).fetch.exchanges).toBe(false);
        });

        it("does not use a stored rate older than the limit", async () => {
            const at = Date.now() - CACHE_POLICY.FX_LAST_GOOD_MAX_AGE_MS - DAY;
            mockGetStorage.mockResolvedValue({[BROWSER_STORAGE.LAST_FX_RATES.key]: {EURUSD: {rate: 1.08, at}}});
            failEurUsd();
            const stores = createStores();

            await start(stores, {});

            expect(stores.runtime.curUsd).toBe(0);
            expect(stores.runtime.baseRatesFallback).toBeNull();
        });

        it("ignores a malformed stored value", async () => {
            mockGetStorage.mockResolvedValue({[BROWSER_STORAGE.LAST_FX_RATES.key]: {EURUSD: {rate: "1.08", at: Date.now()}}});
            failEurUsd();
            const stores = createStores();

            await start(stores, {});

            expect(stores.runtime.curUsd).toBe(0);
        });

        it("falls back to a rate fetched earlier in the same session, and clears the date once a fetch succeeds", async () => {
            const stores = createStores();
            await start(stores, {});
            expect(stores.runtime.curUsd).toBe(1.1);

            fetchAdapterDep.fetchExchangesData.mockRejectedValueOnce(new Error("offline"));
            await adapter.refreshExchangeRates(stores);
            expect(stores.runtime.curUsd).toBe(1.1);
            expect(stores.runtime.baseRatesFallback?.source).toBe("saved");

            await adapter.refreshExchangeRates(stores);
            expect(stores.runtime.baseRatesFallback).toBeNull();
            expect(stores.runtime.baseRatesOk).toBe(true);
        });

        describe("ECB reference rates", () => {
            const ECB_DATE = Date.UTC(2026, 11, 18);

            it("are not requested when fx-rate.net delivered every base pair", async () => {
                await start(createStores(), {});

                expect(fetchAdapterDep.fetchEcbExchangeRates).not.toHaveBeenCalled();
            });

            it("stand in for a failed pair, ahead of a saved rate", async () => {
                mockGetStorage.mockResolvedValue({
                    [BROWSER_STORAGE.LAST_FX_RATES.key]: {EURUSD: {rate: 1.08, at: Date.now() - DAY}}
                });
                failEurUsd();
                fetchAdapterDep.fetchEcbExchangeRates.mockResolvedValue({
                    date: ECB_DATE,
                    rates: [{key: "EURUSD", value: 1.0704}]
                });
                const stores = createStores();

                await start(stores, {});

                expect(fetchAdapterDep.fetchEcbExchangeRates).toHaveBeenCalledWith(["EURUSD"], expect.anything());
                expect(stores.runtime.curUsd).toBe(1.0704);
                expect(stores.runtime.infoExchanges.get("EURUSD")).toBe(1.0704);
                expect(stores.runtime.baseRatesFallback).toEqual({source: "ecb", asOf: ECB_DATE});
                expect(stores.runtime.baseRatesOk).toBe(false);
                // Not saved: the saved rates are fx-rate.net's, with their fetch time.
                expect(mockSetStorage).not.toHaveBeenCalled();
            });

            it("leave the saved rate as the next fallback when the ECB fails too", async () => {
                const at = Date.now() - DAY;
                mockGetStorage.mockResolvedValue({[BROWSER_STORAGE.LAST_FX_RATES.key]: {EURUSD: {rate: 1.08, at}}});
                failEurUsd();
                const stores = createStores();

                await start(stores, {});

                expect(fetchAdapterDep.fetchEcbExchangeRates).toHaveBeenCalledTimes(1);
                expect(stores.runtime.curUsd).toBe(1.08);
                expect(stores.runtime.baseRatesFallback).toEqual({source: "saved", asOf: at});
            });

            it("are used on a refresh, with the divisors written before the quote cache is cleared", async () => {
                const stores = createStores();
                await start(stores, {});
                stores.records.accounts.items = [{cID: 2, cCurrency: "USD"}];
                stores.settings.activeAccountId = 2;
                fetchAdapterDep.fetchExchangesData.mockRejectedValueOnce(new Error("offline"));
                fetchAdapterDep.fetchEcbExchangeRates.mockResolvedValue({
                    date: ECB_DATE,
                    rates: [{key: "USDEUR", value: 0.934}]
                });
                const divisorsAtClear: number[] = [];
                stores.runtime.clearStocksPages = vi.fn(() => {
                    divisorsAtClear.push(stores.runtime.curEur);
                });

                await adapter.refreshExchangeRates(stores);

                expect(stores.runtime.curEur).toBe(0.934);
                // Once after the reset, once after the ECB rate moved it.
                expect(divisorsAtClear).toEqual([0, 0.934]);
            });
        });

        it("still boots when saving the rates fails", async () => {
            mockSetStorage.mockRejectedValue(new Error("quota exceeded"));
            const stores = createStores();

            const status = await start(stores, {});

            expect(status.fetch.exchanges).toBe(true);
            expect(stores.runtime.curUsd).toBe(1.1);
        });
    });

    describe("updateExchangeRates", () => {
        it("replaces the rate from the start, and in the info bar too", async () => {
            const stores = createStores();
            await start(stores, {});
            fetchAdapterDep.fetchExchangesData.mockResolvedValueOnce([{key: "EURUSD", value: 1.13}]);

            await adapter.updateExchangeRates(stores);

            expect([stores.runtime.curUsd, stores.runtime.curEur]).toEqual([1.13, 1]);
            expect(stores.runtime.infoExchanges.get("EURUSD")).toBe(1.13);
            expect(mockSetStorage).toHaveBeenLastCalledWith(
                BROWSER_STORAGE.LAST_FX_RATES.key,
                {EURUSD: {rate: 1.13, at: expect.any(Number)}}
            );
        });

        it.each([
            ["fails", () => Promise.reject(new Error("offline"))],
            ["delivers nothing", () => Promise.resolve([])]
        ])("keeps the rate in use when the fetch %s, says so, and recovers", async (_name, answer) => {
            const stores = createStores();
            await start(stores, {});
            fetchAdapterDep.fetchExchangesData.mockImplementationOnce(answer);

            const running = adapter.updateExchangeRates(stores);
            expect(stores.runtime.curUsd).toBe(1.1);
            await running;

            expect(stores.runtime.curUsd).toBe(1.1);
            expect(stores.runtime.baseRatesOk).toBe(false);
            expect(stores.runtime.baseRatesFallback).toEqual({source: "saved", asOf: expect.any(Number)});

            await adapter.updateExchangeRates(stores);
            expect(stores.runtime.baseRatesOk).toBe(true);
            expect(stores.runtime.baseRatesFallback).toBeNull();
        });

        it("drops the answer when the display currency changed meanwhile", async () => {
            const stores = createStores();
            await start(stores, {});
            const running = adapter.updateExchangeRates(stores);
            stores.records.accounts.items = [{cID: 1, cCurrency: "USD"}];
            stores.runtime.curUsd = 1;

            await running;

            expect(stores.runtime.curUsd).toBe(1);
        });

        it("drops the answer when aborted", async () => {
            const stores = createStores();
            await start(stores, {});
            const controller = new AbortController();
            fetchAdapterDep.fetchExchangesData.mockResolvedValueOnce([{key: "EURUSD", value: 1.13}]);
            const running = adapter.updateExchangeRates(stores, controller.signal);
            controller.abort();

            await running;

            expect(stores.runtime.curUsd).toBe(1.1);
        });

        describe("when the start found no usable rate", () => {
            const tooOld = Date.now() - CACHE_POLICY.FX_LAST_GOOD_MAX_AGE_MS - 60_000;

            async function startWithoutRate() {
                mockGetStorage.mockResolvedValue({
                    [BROWSER_STORAGE.LAST_FX_RATES.key]: {EURUSD: {rate: 1.08, at: tooOld}}
                });
                fetchAdapterDep.fetchExchangesData.mockResolvedValue([]);
                const stores = createStores();
                await start(stores, {});
                expect(stores.runtime.curUsd).toBe(0);
                return stores;
            }

            it("takes the ECB rate if the fetch fails again", async () => {
                const stores = await startWithoutRate();
                const date = Date.UTC(2026, 11, 18);
                fetchAdapterDep.fetchEcbExchangeRates.mockResolvedValue({date, rates: [{key: "EURUSD", value: 1.07}]});

                await adapter.updateExchangeRates(stores);

                expect([stores.runtime.curUsd, stores.runtime.curEur]).toEqual([1.07, 1]);
                expect(stores.runtime.baseRatesFallback).toEqual({source: "ecb", asOf: date});
                expect(stores.runtime.baseRatesOk).toBe(false);
            });

            it("does not name a saved rate that is too old to be used", async () => {
                const stores = await startWithoutRate();

                await adapter.updateExchangeRates(stores);

                expect(stores.runtime.curUsd).toBe(0);
                expect(stores.runtime.baseRatesOk).toBe(false);
                expect(stores.runtime.baseRatesFallback).toBeNull();
            });

            it("drops the ECB rate when the display currency changed meanwhile", async () => {
                const stores = await startWithoutRate();
                fetchAdapterDep.fetchEcbExchangeRates.mockImplementation(async () => {
                    stores.records.accounts.items = [{cID: 1, cCurrency: "USD"}];
                    return {date: Date.now(), rates: [{key: "EURUSD", value: 1.07}]};
                });

                await adapter.updateExchangeRates(stores);

                expect(stores.runtime.curUsd).toBe(0);
            });
        });

        it("requests nothing while the provider is deactivated", async () => {
            await adapter.updateExchangeRates(createStores({settings: {service: "none"}}));
            expect(fetchAdapterDep.fetchExchangesData).not.toHaveBeenCalled();
        });
    });

    describe("refreshExchangeRates", () => {
        it("re-fetches the pairs for the CURRENT display currency, not the boot one", async () => {
            const stores = createStores();

            await start(stores, {});
            expect(fetchAdapterDep.fetchExchangesData.mock.calls[0][0]).toEqual(["EURUSD"]);
            expect(stores.runtime.curUsd).toBe(1.1);
            expect(stores.runtime.curEur).toBe(1);

            // The user switches to a USD-denominated account.
            stores.records.accounts.items = [{cID: 2, cCurrency: "USD"}];
            stores.settings.activeAccountId = 2;
            fetchAdapterDep.fetchExchangesData.mockClear();

            await adapter.refreshExchangeRates(stores);

            expect(fetchAdapterDep.fetchExchangesData).toHaveBeenCalledTimes(1);
            expect(fetchAdapterDep.fetchExchangesData.mock.calls[0][0]).toEqual(["USDEUR"]);
            // Both divisors now describe USD: the self-pair is 1, and the other
            // is freshly fetched. Before the fix curEur was still the 1 seeded
            // for EUR at boot, so a EUR-quoted stock was left unconverted.
            expect(stores.runtime.curUsd).toBe(1);
            expect(stores.runtime.curEur).toBe(1.0);
        });

        it("leaves no rate when the fetch fails, rather than keeping the previous currency's rate", async () => {
            const stores = createStores();
            await start(stores, {});
            expect(stores.runtime.curUsd).toBe(1.1);

            stores.records.accounts.items = [{cID: 2, cCurrency: "USD"}];
            stores.settings.activeAccountId = 2;
            fetchAdapterDep.fetchExchangesData.mockRejectedValueOnce(new Error("offline"));

            const ok = await adapter.refreshExchangeRates(stores);

            expect(ok).toBe(false);
            // USD is the account's own currency now. 0 is "no rate": the old
            // account's 1 for EUR would show EUR prices as USD.
            expect(stores.runtime.curUsd).toBe(1);
            expect(stores.runtime.curEur).toBe(0);
            // The EURUSD rate remembered from boot is not borrowed for USDEUR.
            expect(stores.runtime.baseRatesFallback).toBeNull();
        });

        // The cache must be cleared in the same synchronous step as the divisor
        // write, not by the caller after awaiting: by then CompanyContent's
        // [curUsd, curEur] watcher has already started its re-fetch, and a later
        // clear wiped that fetch's stock claims, discarding its write-back.
        it("clears the quote cache right after writing the new divisors, inside the call", async () => {
            const stores = createStores();
            await start(stores, {});
            stores.records.accounts.items = [{cID: 2, cCurrency: "USD"}];
            stores.settings.activeAccountId = 2;
            const divisorsAtClear: number[] = [];
            stores.runtime.clearStocksPages = vi.fn(() => {
                divisorsAtClear.push(stores.runtime.curEur);
            });
            fetchAdapterDep.fetchExchangesData.mockResolvedValueOnce([{key: "USDEUR", value: 0.9}]);

            await adapter.refreshExchangeRates(stores);

            // Once after the reset, once after the fetched rate landed.
            expect(divisorsAtClear).toEqual([0, 0.9]);
        });

        // A failed fetch leaves both divisors at their reset values, so the
        // watcher does not fire again: a second clear would wipe the page
        // generation of the re-fetch it started after the reset, and the
        // visible rows would keep the old quotes with nothing re-triggering.
        it("does not clear the quote cache a second time when the fetch leaves the divisors unchanged", async () => {
            const stores = createStores();
            await start(stores, {});
            stores.records.accounts.items = [{cID: 2, cCurrency: "USD"}];
            stores.settings.activeAccountId = 2;
            stores.runtime.clearStocksPages = vi.fn();
            fetchAdapterDep.fetchExchangesData.mockRejectedValueOnce(new Error("offline"));

            await adapter.refreshExchangeRates(stores);

            // Only the clear that accompanies the reset.
            expect(stores.runtime.clearStocksPages).toHaveBeenCalledTimes(1);
        });

        // The info bar still converts the commodity prices loaded before.
        it.each([
            {saved: undefined, eur: 0},
            {saved: 0.9, eur: 0.9}
        ])("matches the rates to a new currency without fetching when the provider is disabled (saved: $saved)", async ({saved, eur}) => {
            const stores = createStores();
            await start(stores, {});
            const toUsdAccount = () => {
                stores.records.accounts.items = [{cID: 2, cCurrency: "USD"}];
                stores.settings.activeAccountId = 2;
            };
            if (saved !== undefined) {
                toUsdAccount();
                fetchAdapterDep.fetchExchangesData.mockResolvedValueOnce([{key: "USDEUR", value: saved}]);
                await adapter.refreshExchangeRates(stores);
            }
            stores.runtime.curUsd = 1.1;
            stores.settings.service = "none";
            toUsdAccount();
            fetchAdapterDep.fetchExchangesData.mockClear();

            await adapter.refreshExchangeRates(stores);

            expect(stores.runtime.curUsd).toBe(1);
            expect(stores.runtime.curEur).toBe(eur);
            expect(fetchAdapterDep.fetchExchangesData).not.toHaveBeenCalled();
        });

        it("clears the quote cache when the provider is disabled, as the caller used to", async () => {
            const stores = createStores({settings: {service: "none"}});

            await adapter.refreshExchangeRates(stores);

            expect(stores.runtime.clearStocksPages).toHaveBeenCalledTimes(1);
        });

        it("does not re-fetch indexes or materials, which are currency-independent", async () => {
            const stores = createStores();
            await start(stores, {});
            fetchAdapterDep.fetchIndexData.mockClear();
            fetchAdapterDep.fetchMaterialData.mockClear();

            await adapter.refreshExchangeRates(stores);

            expect(fetchAdapterDep.fetchIndexData).not.toHaveBeenCalled();
            expect(fetchAdapterDep.fetchMaterialData).not.toHaveBeenCalled();
        });

        it("skips the network entirely when the provider is disabled", async () => {
            const stores = createStores({settings: {service: "none"}});

            const ok = await adapter.refreshExchangeRates(stores);

            expect(ok).toBe(false);
            expect(fetchAdapterDep.fetchExchangesData).not.toHaveBeenCalled();
        });

        // No test for the `basePairs.length === 0` branch: with
        // CURRENCIES.SUPPORTED = ["EUR", "USD"] one of the two derived codes is
        // always a real pair, so it is unreachable. It is a guard for a future
        // single-currency configuration, not live behaviour, and a test that
        // set it up would be asserting against a mock rather than the code.

        it("does not write anything once the signal is aborted", async () => {
            const stores = createStores();
            const controller = new AbortController();
            controller.abort();

            const ok = await adapter.refreshExchangeRates(stores, controller.signal);

            expect(ok).toBe(false);
            expect(fetchAdapterDep.fetchExchangesData).not.toHaveBeenCalled();
        });
    });

    it("resolves with an aborted status without touching storage or the database when the signal is already aborted", async () => {
        const controller = new AbortController();
        controller.abort();
        const stores = createStores();

        const status = await start(stores, {}, controller.signal);

        expect(status).toEqual({
            storage: "aborted",
            db: "aborted",
            fetch: {exchanges: false, indexes: false, materials: false}
        });
        expect(mockGetStorage).not.toHaveBeenCalled();
        expect(databaseAdapterDep.connect).not.toHaveBeenCalled();
    });

    it("skips all external fetch calls when the selected provider is 'none', while storage/db still succeed", async () => {
        const stores = createStores({settings: {service: "none"}});

        const status = await start(stores, {});

        expect(status.storage).toBe("ok");
        expect(status.db).toBe("ok");
        expect(status.fetch).toEqual({exchanges: false, indexes: false, materials: false});
        expect(fetchAdapterDep.fetchExchangesData).not.toHaveBeenCalled();
    });

    it("tolerates a partial external-fetch failure without throwing", async () => {
        fetchAdapterDep.fetchMaterialData.mockRejectedValueOnce(new Error("materials down"));
        const stores = createStores();

        const status = await start(stores, {});

        expect(status.fetch.materials).toBe(false);
        expect(status.fetch.indexes).toBe(true);
        expect(status.fetch.exchanges).toBe(true);
    });

    // Derived live, NOT returned from the boot-time snapshot. The old body
    // computed the live values and then returned `lastStatusSnapshot ?? derived`
    // — and since the snapshot is assigned on every exit path of initializeApp
    // (success, abort AND catch), it was always set after boot and `derived` was
    // always discarded. Wired to a status indicator that would have frozen at
    // boot-time status and could never reflect a later DB disconnect, which
    // connectionManager explicitly performs on onversionchange.
    it("getStatus() reflects a disconnect that happened after a successful boot", async () => {
        const stores = createStores();
        databaseAdapterDep.isConnected.mockReturnValue(true);
        const bootStatus = await start(stores, {});
        expect(bootStatus.db).toBe("ok");

        databaseAdapterDep.isConnected.mockReturnValue(false);

        expect(adapter.getStatus(stores).db).toBe("error");
    });

    // The one thing the snapshot still contributes. An aborted phase is
    // indistinguishable from a failed one when observed live (both are simply
    // "not ok"), so a remembered "aborted" is preferred over a live "error" —
    // but never over a live "ok", since a phase that works now works now.
    it("getStatus() prefers a remembered 'aborted' over a live 'error'", async () => {
        const stores = createStores();
        const controller = new AbortController();
        controller.abort();

        const bootStatus = await start(stores, {}, controller.signal);
        expect(bootStatus.db).toBe("aborted");

        databaseAdapterDep.isConnected.mockReturnValue(false);

        expect(adapter.getStatus(stores).db).toBe("aborted");
    });

    it("getStatus() derives a live snapshot from store state when initializeApp has not run yet", () => {
        const stores = createStores();
        stores.runtime.infoExchanges.set("EURUSD", 1.1);
        databaseAdapterDep.isConnected.mockReturnValue(true);

        const status = adapter.getStatus(stores);

        // Storage has genuinely not been read yet at this point — nothing has
        // called initializeApp — so "error" is the honest answer. It used to
        // report "ok" here purely because the fixture's activeAccountId is 1.
        expect(status).toEqual({
            storage: "error",
            db: "ok",
            fetch: {exchanges: true, indexes: false, materials: false}
        });
    });

    // storage and db are independent subsystems (browser.storage.local vs
    // IndexedDB). getStatus used to derive BOTH from the database connection
    // flag, so a disconnected DB claimed storage was broken too.
    it("getStatus() reports a db error without claiming storage also failed", async () => {
        const stores = createStores();
        await start(stores, {title: "t", message: "m"});
        databaseAdapterDep.isConnected.mockReturnValue(false);

        const status = adapter.getStatus(stores);

        expect(status.storage).toBe("ok");
        expect(status.db).toBe("error");
    });

    it("getStatus() reports storage ok for an empty install, where no account is active", async () => {
        // THE REGRESSION. `-1` is not an error value: it is
        // BROWSER_STORAGE.ACTIVE_ACCOUNT_ID's shipped default and
        // INDEXED_DB.INVALID_ID, the documented "no active account" sentinel
        // that deleteActiveAccountUsecase and the import path both deliberately
        // write. getStatus inferred storage health from
        // `activeAccountId !== -1`, so a user who had just installed the
        // extension — or had just deleted their last account — had storage
        // working perfectly and was told `storage: "error"`.
        const stores = createStores({settings: {activeAccountId: -1}});
        await start(stores, {title: "t", message: "m"});

        expect(adapter.getStatus(stores).storage).toBe("ok");
    });

    it("getStatus() reports a storage error when the storage read itself fails", async () => {
        // Phase 1 rethrows, so the failure is what makes this the real
        // negative case rather than the "not attempted yet" one above.
        mockGetStorage.mockRejectedValue(new Error("storage unavailable"));
        const stores = createStores();

        await expect(
            start(stores, {title: "t", message: "m"})
        ).rejects.toThrow();

        expect(adapter.getStatus(stores).storage).toBe("error");
    });

    describe("aborted while a step is running", () => {
        let controller: AbortController;
        const abortDuring = (mock: ReturnType<typeof vi.fn>, result: unknown) =>
            mock.mockImplementationOnce(async () => {
                controller.abort();
                return result;
            });
        const LOADED = {accountsDB: [{cID: 1}], bookingsDB: [], bookingTypesDB: [], stocksDB: []};

        beforeEach(() => {
            controller = new AbortController();
        });

        it("does not apply settings that arrive afterwards, nor open the database", async () => {
            abortDuring(mockGetStorage, {});
            const stores = createStores();

            expect(await adapter.initializeApp(stores as any, {}, controller.signal))
                .toEqual({storage: "aborted", db: "aborted"});
            expect(stores.settings.init).not.toHaveBeenCalled();
            expect(databaseAdapterDep.connect).not.toHaveBeenCalled();
        });

        it.each(["connect", "getAccountRecords"] as const)("loads no records after an abort in %s", async (step) => {
            abortDuring(databaseAdapterDep[step], LOADED);
            const stores = createStores();

            expect((await adapter.initializeApp(stores as any, {}, controller.signal)).db).toBe("aborted");
            expect(stores.records.init).not.toHaveBeenCalled();
        });

        it("loads no records after an abort while it reads those of another account", async () => {
            databaseAdapterDep.getAccountRecords.mockResolvedValueOnce(LOADED);
            abortDuring(databaseAdapterDep.getAccountRecords, LOADED);
            const stores = createStores({settings: {activeAccountId: 99}});

            expect((await adapter.initializeApp(stores as any, {}, controller.signal)).db).toBe("aborted");
            expect(databaseAdapterDep.getAccountRecords).toHaveBeenCalledTimes(2);
            expect(stores.records.init).not.toHaveBeenCalled();
        });

        it.each(["fetchExternalData", "refreshExchangeRates"] as const)("%s writes no rate", async (method) => {
            abortDuring(fetchAdapterDep.fetchExchangesData, [{key: "EURUSD", value: 1.3}]);
            const stores = createStores();

            await adapter[method](stores as any, controller.signal);

            expect(stores.runtime.curUsd).not.toBe(1.3);
            expect(stores.runtime.infoIndexes.size).toBe(0);
        });

        it.each(["fetchExternalData", "refreshExchangeRates"] as const)("%s writes no ECB rate", async (method) => {
            fetchAdapterDep.fetchExchangesData.mockResolvedValue([]);
            abortDuring(fetchAdapterDep.fetchEcbExchangeRates, {date: 1, rates: [{key: "EURUSD", value: 1.3}]});
            const stores = createStores();

            await adapter[method](stores as any, controller.signal);

            expect(fetchAdapterDep.fetchEcbExchangeRates).toHaveBeenCalledTimes(1);
            expect(stores.runtime.curUsd).not.toBe(1.3);
            expect(stores.runtime.baseRatesFallback).toBeNull();
        });
    });
});
