/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {defineStore} from "pinia";
import {computed, ref} from "vue";

import type {BaseRatesFallback, DialogNameType, TeleportState, ViewTypeSelectionType} from "@/domain/types";
import {log} from "@/domain/utils/utils";

/**
 * Pinia store for runtime and UI state.
 *
 * This store manages volatile application state that does not require persistence,
 * such as navigation, dialog visibility, loading indicators, and temporary UI overrides.
 *
 * @module stores/runtime
 * @returns An object containing reactive runtime state and
 * methods to mutate or reset transient UI data.
 */
export const useRuntimeStore = defineStore("runtime", function () {
    const DEFAULT_TELEPORT_STATE: TeleportState = {
        dialogName: undefined,
        dialogOk: true,
        dialogVisibility: false
    };

    /**
     * Currently active entity identifier.
     *
     * A value of `-1` indicates that no entity is selected.
     */
    const activeId = ref<number>(-1);

    /** Currently active application view. */
    const currentView = ref<ViewTypeSelectionType>("home");

    /** Name of the currently active dialog/teleport component. */
    const dialogName = ref<DialogNameType | undefined>();

    /** Indicates whether the dialog confirmation action is allowed. */
    const dialogOk = ref<boolean>(true);

    /** Controls dialog visibility. */
    const dialogVisibility = ref<boolean>(false);

    /** Exchange-related info counters. */
    const infoExchanges = ref<Map<string, number>>(new Map());

    /** Index-related info counters. */
    const infoIndexes = ref<Map<string, number>>(new Map());

    /** Material-related info counters. */
    const infoMaterials = ref<Map<string, number>>(new Map());

    /** USD per unit of the display currency; 0 while there is no rate. */
    const curUsd = ref<number>(0);

    /** EUR per unit of the display currency; 0 while there is no rate. */
    const curEur = ref<number>(0);

    /**
     * Whether the last settled base-rate fetch delivered every pair that
     * `curUsd`/`curEur` are seeded from (written by the app adapter). False
     * means a rate is missing or a fallback, which the degraded-fetch banner reports.
     */
    const baseRatesOk = ref<boolean>(true);

    /**
     * When a base-rate fetch failed, what stands in for it: the ECB's daily
     * reference rate or a rate saved from an earlier fetch, with the date of
     * that rate (epoch ms). `null` when no fallback is in use. Written by the
     * app adapter; the degraded-fetch banner names the source and date.
     */
    const baseRatesFallback = ref<BaseRatesFallback | null>(null);

    /**
     * True during the first load of exchange rates and market data, which runs
     * while the app is already in use (`externalDataLoader.ts`). Quotes wait for
     * it before they are converted, and the degraded-fetch banner stays hidden.
     */
    const isExternalDataPending = ref<boolean>(false);

    /**
     * True while the exchange rates are fetched again after a change of the
     * display currency or the quote service (`externalDataLoader.ts`). Quotes
     * wait for it too: until then there is no rate to convert them with.
     */
    const areRatesPending = ref<boolean>(false);

    /** Current page index for stocks pagination. */
    const stocksPage = ref<number>(1);

    /** Global flag indicating if a network download operation is active. */
    const isDownloading = ref<boolean>(false);

    /** Specific flag indicating if stock data is being fetched or processed. */
    const isStockLoading = ref<boolean>(false);

    /**
     * Number of in-flight callers currently holding the download/stock-loading
     * flags up. Multiple independent call sites (header-bar refresh, per-row
     * quote update, company-page loads) can overlap; a plain boolean would let
     * whichever finishes first clear the flag while another is still running.
     */
    const downloadRefCount = ref<number>(0);
    const stockLoadingRefCount = ref<number>(0);

    /** Marks one caller as downloading; pair with exactly one endDownload(). */
    function beginDownload(): void {
        downloadRefCount.value += 1;
        isDownloading.value = true;
    }

    /** Releases one caller's downloading claim; only clears the flag once all have. */
    function endDownload(): void {
        downloadRefCount.value = Math.max(0, downloadRefCount.value - 1);
        if (downloadRefCount.value === 0) isDownloading.value = false;
    }

    /** Marks one caller as stock-loading; pair with exactly one endStockLoading(). */
    function beginStockLoading(): void {
        stockLoadingRefCount.value += 1;
        isStockLoading.value = true;
    }

    /** Releases one caller's stock-loading claim; only clears the flag once all have. */
    function endStockLoading(): void {
        stockLoadingRefCount.value = Math.max(0, stockLoadingRefCount.value - 1);
        if (stockLoadingRefCount.value === 0) isStockLoading.value = false;
    }

    const getCurrentView = computed((): ViewTypeSelectionType => currentView.value);

    /**
     * When each stock's quote was last loaded (ms since epoch), keyed by stock
     * id. Used to expire the marker after some time, so rates can refresh.
     *
     * Keyed by STOCK, not by page number: `CompanyContent`'s holding sweep
     * pages `portfolio.active` in its default order, while the visible-row
     * refresh pages the table's SORTED order. Under one page number they hold
     * different stocks, so a page marker from one would wrongly stand in for
     * the other.
     */
    const loadedStocksAt = ref<Map<number, number>>(new Map());

    /**
     * Per-stock claim: the generation of the most recently started fetch that covers the stock.
     * Several callers (visible-row refresh, holding sweep, header-bar refresh-all, add/update dialogs)
     * can have fetches in flight at once, each with its own AbortController. A fetch writes back only
     * the stocks it still owns, so a superseded response is discarded instead of clobbering fresher
     * data.
     *
     * Per stock rather than per page number for the same reason as `loadedStocksAt`: a page number
     * names different stocks in the sorted table and in the sweep.
     */
    const stockClaims = ref<Map<number, number>>(new Map());

    /**
     * Source of every generation number, never reset — not even by
     * `clearStocksPages()`, which empties the map above. A counter that
     * restarted after that clear handed the first new fetch the SAME number as
     * a fetch still in flight from before it, and that stale fetch then passed
     * `isStockClaimCurrent` and wrote back after all. Header-bar "update
     * quotes" hits exactly this: it clears, then immediately claims page 1's
     * stocks while a mount-time load of them may still be pending. A number
     * drawn from here is strictly greater than any issued before, so it can
     * never collide with an outstanding one.
     */
    let lastClaimGeneration = 0;

    /** Starts a fetch attempt for these stocks; returns its generation number. */
    function claimStocks(stockIds: readonly number[]): number {
        lastClaimGeneration += 1;
        for (const id of stockIds) stockClaims.value.set(id, lastClaimGeneration);
        return lastClaimGeneration;
    }

    /** Returns whether `generation` is still the most recently started fetch covering `stockId`. */
    function isStockClaimCurrent(stockId: number, generation: number): boolean {
        return stockClaims.value.get(stockId) === generation;
    }

    /** Returns whether some fetch has claimed `stockId` since the last `clearStocksPages`. */
    function isStockClaimed(stockId: number): boolean {
        return stockClaims.value.has(stockId);
    }

    /**
     * Forgets every quote's freshness and every claim: "every loaded quote is stale now". Clearing the
     * claims also discards each in-flight fetch's write-back: its stocks' claims come back
     * `undefined`, or, once a newer fetch claims them, as a number greater than its own (see
     * `lastClaimGeneration`), so they never match its generation again.
     */
    function clearStocksPages(): void {
        loadedStocksAt.value.clear();
        stockClaims.value.clear();
    }

    /** Marks these stocks' quotes as loaded "now". */
    function markStocksLoaded(stockIds: readonly number[]): void {
        const now = Date.now();
        for (const id of stockIds) loadedStocksAt.value.set(id, now);
    }

    /**
     * Returns whether a stock's quote was loaded no longer than `maxAgeMs` ago. A load time in the
     * future does not count: the clock was set back, so the real age is unknown.
     */
    function isStockFresh(stockId: number, maxAgeMs: number): boolean {
        const ts = loadedStocksAt.value.get(stockId);
        if (ts === undefined) return false;
        const age = Date.now() - ts;
        return age >= 0 && age <= maxAgeMs;
    }

    /**
     * Configures and displays a dialog via the teleport system.
     *
     * @param entry - The dialog configuration details.
     */
    function setTeleport(entry: TeleportState): void {
        dialogName.value = entry.dialogName;
        dialogOk.value = entry.dialogOk;
        dialogVisibility.value = entry.dialogVisibility;
    }

    /**
     * Resets the teleport dialog state to hidden/default values.
     */
    function resetTeleport(): void {
        setTeleport(DEFAULT_TELEPORT_STATE);
        dialogName.value = undefined;
    }

    /**
     * Updates the active view and performs necessary state resets.
     *
     * @param view - The target view identifier to switch to.
     */
    function setCurrentView(view: ViewTypeSelectionType): void {
        currentView.value = view;

        // Ensure the UI state is clean when navigating
        resetTeleport();
    }

    return {
        activeId,
        curUsd,
        curEur,
        baseRatesOk,
        baseRatesFallback,
        isExternalDataPending,
        areRatesPending,
        dialogName,
        dialogOk,
        dialogVisibility,
        getCurrentView,
        infoExchanges,
        infoIndexes,
        infoMaterials,
        isDownloading,
        isStockLoading,
        beginDownload,
        endDownload,
        beginStockLoading,
        endStockLoading,
        stocksPage,
        loadedStocksAt,
        setTeleport,
        resetTeleport,
        clearStocksPages,
        markStocksLoaded,
        isStockFresh,
        claimStocks,
        isStockClaimCurrent,
        isStockClaimed,
        setCurrentView
    };
});

log("STORES runtime");

