/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {BROWSER_STORAGE} from "@/domain/constants";
import type {StorageDataType} from "@/domain/types";
import {setRuntimeDebugLogs} from "@/domain/utils/utils";
import {attachStoreDeps} from "@/adapters/ui/stores/deps";
import {setActiveTestPinia} from "@test/pinia";

// Mock persistence domain used by the settings store
const mockSetStorage = vi.fn();
vi.mock("@/adapters/driven/storageAdapter", () => ({
    storageAdapter: () => ({
        getStorage: vi.fn(),
        setStorage: mockSetStorage,
        addStorageChangedListener: vi.fn()
    })
}));

describe("Settings Store", () => {
    // `setRuntimeDebugLogs` is a module-level singleton in the domain layer —
    // the store's `watch(debugLogs, ...)` applies it as a side effect, so a
    // test that ends with the setting on has to flip it back off or it leaks
    // into whichever test (in any file) runs next.
    afterEach(() => {
        setRuntimeDebugLogs(false);
    });

    beforeEach(() => {
        const pinia = setActiveTestPinia();
        attachStoreDeps(pinia, {
            storageAdapter: () => ({
                clearStorage: vi.fn().mockResolvedValue(undefined),
                getStorage: vi.fn(),
                setStorage: mockSetStorage,
                addStorageChangedListener: vi.fn(() => vi.fn()),
                installStorageLocal: vi.fn().mockResolvedValue(undefined)
            }),
            alertAdapter: {
                feedbackInfo: vi.fn(),
                feedbackWarning: vi.fn(),
                feedbackConfirm: vi.fn(),
                feedbackError: vi.fn()
            }
        });
    });

    it("init() should hydrate state from provided storage", () => {
        const store = useSettingsStore();

        const storage: StorageDataType = {
            [BROWSER_STORAGE.SKIN.key]: "forest",
            [BROWSER_STORAGE.BOOKINGS_PER_PAGE.key]: 15,
            [BROWSER_STORAGE.STOCKS_PER_PAGE.key]: 20,
            [BROWSER_STORAGE.DIVIDENDS_PER_PAGE.key]: 25,
            [BROWSER_STORAGE.WIN_LOSS_PER_PAGE.key]: 27,
            [BROWSER_STORAGE.SUMS_PER_PAGE.key]: 30,
            [BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key]: 42,
            [BROWSER_STORAGE.SERVICE.key]: "alphavantage",
            [BROWSER_STORAGE.MATERIALS.key]: ["au", "cu"],
            [BROWSER_STORAGE.MARKETS.key]: ["XETRA"],
            [BROWSER_STORAGE.INDEXES.key]: ["dax"],
            [BROWSER_STORAGE.EXCHANGES.key]: ["EURUSD", "USDJPY"],
            [BROWSER_STORAGE.DEBUG_LOGS.key]: true
        };

        store.init(storage);

        expect(store.skin).toBe("forest");
        expect(store.bookingsPerPage).toBe(15);
        expect(store.stocksPerPage).toBe(20);
        expect(store.dividendsPerPage).toBe(25);
        expect(store.winLossPerPage).toBe(27);
        expect(store.sumsPerPage).toBe(30);
        expect(store.activeAccountId).toBe(42);
        expect(store.service).toBe("alphavantage");
        expect(store.materials).toEqual(["au", "cu"]);
        expect(store.markets).toEqual(["XETRA"]);
        expect(store.indexes).toEqual(["dax"]);
        expect(store.exchanges).toEqual(["EURUSD", "USDJPY"]);
        expect(store.debugLogs).toBe(true);
    });

    it("setters should update state and persist via setStorage", async () => {
        const store = useSettingsStore();

        await store.setBookingsPerPage(12);
        expect(store.bookingsPerPage).toBe(12);
        expect(mockSetStorage).toHaveBeenCalledWith(
            BROWSER_STORAGE.BOOKINGS_PER_PAGE.key,
            12
        );

        await store.setStocksPerPage(18);
        expect(store.stocksPerPage).toBe(18);
        expect(mockSetStorage).toHaveBeenCalledWith(
            BROWSER_STORAGE.STOCKS_PER_PAGE.key,
            18
        );

        await store.setDividendsPerPage(22);
        expect(store.dividendsPerPage).toBe(22);
        expect(mockSetStorage).toHaveBeenCalledWith(
            BROWSER_STORAGE.DIVIDENDS_PER_PAGE.key,
            22
        );

        await store.setWinLossPerPage(14);
        expect(store.winLossPerPage).toBe(14);
        expect(mockSetStorage).toHaveBeenCalledWith(
            BROWSER_STORAGE.WIN_LOSS_PER_PAGE.key,
            14
        );

        await store.setSumsPerPage(7);
        expect(store.sumsPerPage).toBe(7);
        expect(mockSetStorage).toHaveBeenCalledWith(
            BROWSER_STORAGE.SUMS_PER_PAGE.key,
            7
        );
    });

    // browser.storage.onChanged fires in EVERY extension context, including the
    // one that performed the write -- so every local updateSetting() round trip
    // came straight back through the listener and re-applied its own value.
    describe("cross-context storage listener", () => {
        function initWithCapturedListener() {
            let listener: ((_changes: Record<string, { newValue?: unknown }>) => void) | undefined;
            const pinia = setActiveTestPinia();
            attachStoreDeps(pinia, {
                storageAdapter: () => ({
                    clearStorage: vi.fn().mockResolvedValue(undefined),
                    getStorage: vi.fn(),
                    setStorage: mockSetStorage,
                    addStorageChangedListener: vi.fn((cb) => {
                        listener = cb;
                        return vi.fn();
                    }),
                    installStorageLocal: vi.fn().mockResolvedValue(undefined)
                }),
                alertAdapter: {
                    feedbackInfo: vi.fn(),
                    feedbackWarning: vi.fn(),
                    feedbackConfirm: vi.fn(),
                    feedbackError: vi.fn()
                }
            });

            const store = useSettingsStore();
            store.init({
                [BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key]: 42,
                [BROWSER_STORAGE.EXCHANGES.key]: ["EURUSD", "USDJPY"]
            } as StorageDataType);

            return {store, fire: (changes: Record<string, { newValue?: unknown }>) => listener?.(changes)};
        }

        it("ignores an echo of the value this context already holds", () => {
            const {store, fire} = initWithCapturedListener();
            const exchangesBefore = store.exchanges;

            fire({
                [BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key]: {newValue: 42},
                [BROWSER_STORAGE.EXCHANGES.key]: {newValue: ["EURUSD", "USDJPY"]}
            });

            expect(store.activeAccountId).toBe(42);
            // Identity, not just equality: cloneStorageValue returns a NEW array,
            // so re-applying an unchanged array changed the ref's identity and
            // re-fired every watcher on it. That is the half of this echo that
            // was not idempotent.
            expect(store.exchanges).toBe(exchangesBefore);
        });

        it("still applies a genuine cross-context change", () => {
            const {store, fire} = initWithCapturedListener();

            fire({
                [BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key]: {newValue: 7},
                [BROWSER_STORAGE.EXCHANGES.key]: {newValue: ["EURUSD"]}
            });

            expect(store.activeAccountId).toBe(7);
            expect(store.exchanges).toEqual(["EURUSD"]);
        });

        it("applies an external change to every persisted setting", () => {
            // init() and the listener loop over the same list; a setting that
            // is loaded but not kept in sync would fail here.
            const {store, fire} = initWithCapturedListener();

            fire({
                [BROWSER_STORAGE.SKIN.key]: {newValue: "forest"},
                [BROWSER_STORAGE.BOOKINGS_PER_PAGE.key]: {newValue: 15},
                [BROWSER_STORAGE.STOCKS_PER_PAGE.key]: {newValue: 20},
                [BROWSER_STORAGE.DIVIDENDS_PER_PAGE.key]: {newValue: 25},
                [BROWSER_STORAGE.WIN_LOSS_PER_PAGE.key]: {newValue: 27},
                [BROWSER_STORAGE.SUMS_PER_PAGE.key]: {newValue: 30},
                [BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key]: {newValue: 7},
                [BROWSER_STORAGE.SERVICE.key]: {newValue: "none"},
                [BROWSER_STORAGE.LAST_EXPORT.key]: {newValue: 1234},
                [BROWSER_STORAGE.CURRENCY.key]: {newValue: "USD"},
                [BROWSER_STORAGE.MATERIALS.key]: {newValue: ["cu"]},
                [BROWSER_STORAGE.MARKETS.key]: {newValue: ["XETRA"]},
                [BROWSER_STORAGE.INDEXES.key]: {newValue: ["dow"]},
                [BROWSER_STORAGE.EXCHANGES.key]: {newValue: ["EURCHF"]},
                [BROWSER_STORAGE.DEBUG_LOGS.key]: {newValue: true}
            });

            expect({
                skin: store.skin,
                bookingsPerPage: store.bookingsPerPage,
                stocksPerPage: store.stocksPerPage,
                dividendsPerPage: store.dividendsPerPage,
                winLossPerPage: store.winLossPerPage,
                sumsPerPage: store.sumsPerPage,
                activeAccountId: store.activeAccountId,
                service: store.service,
                lastExport: store.lastExport,
                currency: store.currency,
                materials: store.materials,
                markets: store.markets,
                indexes: store.indexes,
                exchanges: store.exchanges,
                debugLogs: store.debugLogs
            }).toEqual({
                skin: "forest",
                bookingsPerPage: 15,
                stocksPerPage: 20,
                dividendsPerPage: 25,
                winLossPerPage: 27,
                sumsPerPage: 30,
                activeAccountId: 7,
                service: "none",
                lastExport: 1234,
                currency: "USD",
                materials: ["cu"],
                markets: ["XETRA"],
                indexes: ["dow"],
                exchanges: ["EURCHF"],
                debugLogs: true
            });
        });

        it("treats a same-length array with different contents as a change", () => {
            // Guards the element-wise half of isSameStorageValue: a length-only
            // comparison would swallow this.
            const {store, fire} = initWithCapturedListener();

            fire({[BROWSER_STORAGE.EXCHANGES.key]: {newValue: ["EURUSD", "EURGBP"]}});

            expect(store.exchanges).toEqual(["EURUSD", "EURGBP"]);
        });

        // Two writes in quick succession: A's echo arrives when memory already
        // holds B. Equality alone saw A != B and applied it, flipping the setting
        // back to A until B's echo restored it, firing every watcher twice more.
        it("ignores a late echo of this context's own earlier write", async () => {
            const {store, fire} = initWithCapturedListener();
            mockSetStorage.mockResolvedValue(undefined);

            await store.setStocksPerPage(11);
            await store.setStocksPerPage(13);

            fire({[BROWSER_STORAGE.STOCKS_PER_PAGE.key]: {newValue: 11}});
            expect(store.stocksPerPage).toBe(13); // was flipped back to 11 here

            fire({[BROWSER_STORAGE.STOCKS_PER_PAGE.key]: {newValue: 13}});
            expect(store.stocksPerPage).toBe(13);
        });

        // activeAccountId is never written through updateSetting: TitleBar,
        // setActiveAccountIdPersisted and the import rollback call setStorage
        // themselves and announce the write with expectStorageEcho instead.
        it("ignores a late echo of an announced direct write", () => {
            const {store, fire} = initWithCapturedListener();

            store.activeAccountId = 7;
            store.expectStorageEcho(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, 7);
            store.activeAccountId = 8;
            store.expectStorageEcho(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, 8);

            fire({[BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key]: {newValue: 7}});
            expect(store.activeAccountId).toBe(8); // was flipped back to 7 here

            fire({[BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key]: {newValue: 8}});
            fire({[BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key]: {newValue: 7}}); // a genuine external change
            expect(store.activeAccountId).toBe(7);
        });

        it("applies a change matching a cancelled announcement", () => {
            const {store, fire} = initWithCapturedListener();

            store.expectStorageEcho(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, 7);
            store.cancelStorageEcho(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key, 7);
            fire({[BROWSER_STORAGE.ACTIVE_ACCOUNT_ID.key]: {newValue: 7}});

            expect(store.activeAccountId).toBe(7);
        });

        it("still applies an external change after its own echoes were consumed", async () => {
            const {store, fire} = initWithCapturedListener();
            mockSetStorage.mockResolvedValue(undefined);

            await store.setStocksPerPage(11);
            fire({[BROWSER_STORAGE.STOCKS_PER_PAGE.key]: {newValue: 11}});
            fire({[BROWSER_STORAGE.STOCKS_PER_PAGE.key]: {newValue: 5}});

            expect(store.stocksPerPage).toBe(5);
        });

        it("does not hold back an echo for a write that failed", async () => {
            const {store, fire} = initWithCapturedListener();
            mockSetStorage.mockRejectedValueOnce(new Error("quota"));

            await store.setStocksPerPage(11);
            // Another context then genuinely writes 11: it must be applied, not
            // swallowed as the echo of the failed local write.
            fire({[BROWSER_STORAGE.STOCKS_PER_PAGE.key]: {newValue: 11}});

            expect(store.stocksPerPage).toBe(11);
        });
    });

    // The four list settings were the last with no setter, so `CheckboxGrid` and
    // `DynamicList` each read their key straight from browser storage into a
    // private ref and wrote back from that copy — a second owner for state this
    // store already holds, and a second hand-rolled copy of the
    // optimistic-update-and-roll-back that `updateSetting` provides.
    describe("snapshot and restore", () => {
        beforeEach(() => mockSetStorage.mockReset().mockResolvedValue(undefined));

        it("restore() applies and persists the given settings only, and snapshot() returns them", async () => {
            const store = useSettingsStore();
            await store.restore({sSkin: "dark", sIndexes: []});

            expect(store.skin).toBe("dark");
            expect(store.indexes).toEqual([]);
            expect(mockSetStorage.mock.calls).toEqual([["sSkin", "dark"], ["sIndexes", []]]);
            expect(store.snapshot()).toMatchObject({
                sSkin: "dark", sIndexes: [], sCurrency: BROWSER_STORAGE.CURRENCY.value
            });
        });

        it("restore() goes on after a setting that cannot be saved", async () => {
            const store = useSettingsStore();
            mockSetStorage.mockRejectedValueOnce(new Error("full"));
            await store.restore({sSkin: "dark", sSumsPerPage: 5});

            expect(store.skin).toBe(BROWSER_STORAGE.SKIN.value);
            expect(store.sumsPerPage).toBe(5);
        });
    });

    describe("list setters", () => {
        it.each([
            ["setIndexes", BROWSER_STORAGE.INDEXES.key, ["dax", "sp"]],
            ["setMaterials", BROWSER_STORAGE.MATERIALS.key, ["au", "brent"]],
            ["setMarkets", BROWSER_STORAGE.MARKETS.key, ["XETRA"]],
            ["setExchanges", BROWSER_STORAGE.EXCHANGES.key, ["EURUSD"]]
        ])("%s applies the value and persists it under its own key", async (setter, key, value) => {
            mockSetStorage.mockResolvedValueOnce(undefined);
            const store = useSettingsStore();

            await (store as unknown as Record<string, (v: string[]) => Promise<void>>)[setter](value);

            expect(mockSetStorage).toHaveBeenCalledWith(key, value);
        });

        // The revert relies on an identity test against the value this call
        // applied. `ref()` stores an object through `toReactive`, so `.value` on
        // an array setting yields a reactive proxy rather than the array that was
        // assigned — a bare `===` was always false and these would never have
        // rolled back. Only primitives had setters before, which is why it went
        // unnoticed.
        it("reverts the optimistic value when the persist fails", async () => {
            const store = useSettingsStore();
            store.init({[BROWSER_STORAGE.MARKETS.key]: ["XETRA"]} as StorageDataType);
            mockSetStorage.mockRejectedValueOnce(new Error("quota"));

            await store.setMarkets(["XETRA", "Frankfurt"]);

            expect(store.markets).toEqual(["XETRA"]);
        });

        // `{rethrow: true}` is what lets a component report the failure in its own
        // surface — CheckboxGrid's inline alert, and DynamicList's need to restore
        // the exchange rate it removed alongside the entry. Neither can act on an
        // error the store has already swallowed into the global alert.
        it("rethrows instead of alerting when asked, still reverting first", async () => {
            const store = useSettingsStore();
            store.init({[BROWSER_STORAGE.EXCHANGES.key]: ["EURUSD"]} as StorageDataType);
            mockSetStorage.mockRejectedValueOnce(new Error("quota"));

            await expect(
                store.setExchanges(["EURUSD", "EURGBP"], {rethrow: true})
            ).rejects.toThrow("quota");
            expect(store.exchanges).toEqual(["EURUSD"]);
        });
    });

    // This is the runtime, no-rebuild alternative to `VITE_DEBUG_LOGS` — see
    // `domain/utils/utils.ts`'s `log()` and `setRuntimeDebugLogs`.
    describe("debugLogs", () => {
        it("defaults to disabled", () => {
            const store = useSettingsStore();

            expect(store.debugLogs).toBe(false);
        });

        it("setDebugLogs updates state and persists it", async () => {
            const store = useSettingsStore();

            await store.setDebugLogs(true);

            expect(store.debugLogs).toBe(true);
            expect(mockSetStorage).toHaveBeenCalledWith(BROWSER_STORAGE.DEBUG_LOGS.key, true);
        });

        // The store owns applying the flag to `log()`'s gate (via a `watch`) —
        // a component only has to write the setting, not remember to call
        // `setRuntimeDebugLogs` itself. Proven end-to-end here rather than by
        // asserting the internal wiring, since that's the behavior that matters.
        it("wires through to log()'s runtime gate", async () => {
            const {log} = await import("@/domain/utils/utils");
            const store = useSettingsStore();
            const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);

            log("STORES settings: before enabling");
            expect(spy).not.toHaveBeenCalled();

            await store.setDebugLogs(true);
            log("STORES settings: after enabling");
            expect(spy).toHaveBeenCalledTimes(1);

            spy.mockRestore();
        });
    });
});
