/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {setActiveTestPinia} from "@test/pinia";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";

// Silence logs in tests
vi.mock("@/domain/utils", () => ({
    DomainUtils: {log: vi.fn()}
}));

describe("Runtime Store", () => {
    beforeEach(() => {
        setActiveTestPinia();
    });

    it("should have sensible defaults", () => {
        const runtime = useRuntimeStore();

        expect(runtime.activeId).toBe(-1);
        expect(runtime.getCurrentView).toBeDefined();
        expect(runtime.dialogName).toBeUndefined();
        expect(runtime.dialogOk).toBe(true);
        expect(runtime.dialogVisibility).toBe(false);
        expect(runtime.curUsd).toBe(0);
        expect(runtime.curEur).toBe(0);
        expect(runtime.stocksPage).toBe(1);
        expect(runtime.isDownloading).toBe(false);
        expect(runtime.isStockLoading).toBe(false);
    });

    it("setTeleport should configure dialog state", () => {
        const runtime = useRuntimeStore();

        runtime.setTeleport({
            dialogName: "deleteBookingType",
            dialogOk: false,
            dialogVisibility: true
        });

        expect(runtime.dialogName).toBe("deleteBookingType");
        expect(runtime.dialogOk).toBe(false);
        expect(runtime.dialogVisibility).toBe(true);
    });

    it("resetTeleport should hide the dialog", () => {
        const runtime = useRuntimeStore();

        // Prepare state
        runtime.setTeleport({
            dialogName: "addAccount",
            dialogOk: false,
            dialogVisibility: true
        });

        // Sanity before reset
        expect(runtime.dialogVisibility).toBe(true);

        runtime.resetTeleport();

        expect(runtime.dialogName).toBeUndefined();
        expect(runtime.dialogOk).toBe(true);
        expect(runtime.dialogVisibility).toBe(false);
    });

    it("setCurrentView should change view and reset teleport state", () => {
        const runtime = useRuntimeStore();

        // Open a dialog first
        runtime.setTeleport({
            dialogName: "importDatabase",
            dialogOk: true,
            dialogVisibility: true
        });

        // Switch to a different view (HOME already default; use a different one)
        const someOtherView = "settings";
        runtime.setCurrentView(someOtherView);

        expect(runtime.getCurrentView).toBe(someOtherView);
        // Teleport should have been reset
        expect(runtime.dialogVisibility).toBe(false);
        expect(runtime.dialogName).toBeUndefined();
        expect(runtime.dialogOk).toBe(true);
    });

    it("clearStocksPages should forget every stock's freshness", () => {
        const runtime = useRuntimeStore();

        runtime.markStocksLoaded([1, 2]);
        expect(runtime.loadedStocksAt.size).toBe(2);

        runtime.clearStocksPages();
        expect(runtime.loadedStocksAt.size).toBe(0);
        expect(runtime.isStockFresh(1, 60_000)).toBe(false);
    });

    it("markStocksLoaded + isStockFresh should track recency per stock", () => {
        const runtime = useRuntimeStore();

        expect(runtime.isStockFresh(1, 60_000)).toBe(false);

        runtime.markStocksLoaded([1]);
        expect(runtime.isStockFresh(1, 60_000)).toBe(true);
        expect(runtime.isStockFresh(2, 60_000)).toBe(false);

        // Make it stale
        runtime.loadedStocksAt.set(1, Date.now() - 120_000);
        expect(runtime.isStockFresh(1, 60_000)).toBe(false);

        // The clock was set back since the load.
        runtime.loadedStocksAt.set(1, Date.now() + 3_600_000);
        expect(runtime.isStockFresh(1, 60_000)).toBe(false);
    });

    it("claimStocks + isStockClaimCurrent should identify the latest fetch per stock", () => {
        const runtime = useRuntimeStore();

        const gen1 = runtime.claimStocks([1, 2]);
        expect(runtime.isStockClaimCurrent(1, gen1)).toBe(true);
        expect(runtime.isStockClaimCurrent(2, gen1)).toBe(true);

        // A newer fetch covering stock 2 (and 3) supersedes the first one for
        // stock 2 only — e.g. a sorted page whose rows overlap the sweep's.
        const gen2 = runtime.claimStocks([2, 3]);
        expect(gen2).not.toBe(gen1);
        expect(runtime.isStockClaimCurrent(1, gen1)).toBe(true);
        expect(runtime.isStockClaimCurrent(2, gen1)).toBe(false);
        expect(runtime.isStockClaimCurrent(2, gen2)).toBe(true);
        expect(runtime.isStockClaimCurrent(3, gen2)).toBe(true);
    });

    it("clearStocksPages should invalidate every claim, not just the freshness", () => {
        const runtime = useRuntimeStore();

        const stale = runtime.claimStocks([1, 2]);
        runtime.markStocksLoaded([1, 2]);

        runtime.clearStocksPages();

        expect(runtime.isStockClaimCurrent(1, stale)).toBe(false);
        expect(runtime.isStockClaimCurrent(2, stale)).toBe(false);
    });

    it("a fetch in flight across clearStocksPages must stay stale after its stocks are re-claimed", () => {
        const runtime = useRuntimeStore();

        // e.g. a mount-time load of stock 1 still pending...
        const staleGen = runtime.claimStocks([1]);
        // ...when refreshAllOnlineData clears and immediately reloads it.
        runtime.clearStocksPages();
        const freshGen = runtime.claimStocks([1]);

        expect(freshGen).not.toBe(staleGen);
        expect(runtime.isStockClaimCurrent(1, staleGen)).toBe(false);
        expect(runtime.isStockClaimCurrent(1, freshGen)).toBe(true);
    });

    it("exposed refs should be mutable for consumers (currency, flags)", () => {
        const runtime = useRuntimeStore();
        runtime.curUsd = 1.1;
        runtime.curEur = 0.95;
        runtime.isDownloading = true;
        runtime.isStockLoading = true;

        expect(runtime.curUsd).toBe(1.1);
        expect(runtime.curEur).toBe(0.95);
        expect(runtime.isDownloading).toBe(true);
        expect(runtime.isStockLoading).toBe(true);
    });
});
