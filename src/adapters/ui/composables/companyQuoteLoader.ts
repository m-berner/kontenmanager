/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The quote-loading orchestration behind `CompanyContent.vue`: the holding
 * sweep, the visible-rows fetch, the FX-divisor refresh, and the two abort
 * controllers that keep them from cancelling each other.
 *
 * Extracted from the SFC so it can be tested (a `<script setup>` block is not
 * importable); the component keeps only the Vue wiring — the divisor `watch`,
 * the lifecycle hooks and the page clamp. Its dependencies are injected, so
 * the tests drive it with plain fakes. See
 * `tests/unit/adapters/ui/composables/companyQuoteLoader.test.ts`.
 *
 * Not a `use*` composable: it holds no reactive state and calls no Vue API.
 */

import {CACHE_POLICY, PORTFOLIO} from "@/domain/constants";
import type {StockItem} from "@/domain/types";

import {planHoldingSweep} from "@/adapters/ui/composables/holdingSweep";
import type {QuoteRefreshRuntime} from "@/adapters/ui/composables/stockQuoteRefresh";

type OnlineLoad = (
    _page: number,
    _options: { signal?: AbortSignal; stockIds?: number[] }
) => Promise<void>;

export interface CompanyQuoteLoaderDeps {
    runtime: QuoteRefreshRuntime & {
        readonly stocksPage: number;
        readonly isExternalDataPending: boolean;
        isStockFresh: (_stockId: number, _maxAgeMs: number) => boolean;
        isStockClaimed: (_stockId: number) => boolean;
    };
    /** `portfolio.active`, the table's rows in default order. */
    getActiveItems: () => StockItem[];
    getStocksPerPage: () => number;
    loadOnlineData: OnlineLoad;
    refreshOnlineData: OnlineLoad;
    /** Shows a non-abort failure; `context` names the path that failed. */
    reportError: (_err: unknown, _context: string) => Promise<void>;
}

const isAbortError = (err: unknown): boolean => {
    return (
        typeof err === "object" &&
        err !== null &&
        "name" in err &&
        (err as { name: unknown }).name === "AbortError"
    );
};

const sameIds = (a: number[], b: number[]): boolean =>
    a.length === b.length && a.every((id, i) => b[i] === id);

/**
 * Extracts stock ids from whatever `update:current-items` hands over.
 *
 * Vuetify does **not** emit the items that were passed in: it emits its
 * internal `DataTableItem` wrappers (`{type, key, index, value, selectable,
 * columns, raw}`), with the original row on `.raw`. Reading `cID` off the
 * wrapper yields `undefined` for every row, and `[undefined × 10]` compares
 * equal to the previous page's, so no page after the first would ever fetch.
 *
 * Unwraps with `.raw ?? row`, so either shape works; the handler is typed
 * `unknown[]` because the emitted shape is a Vuetify version detail. The table
 * also sets `item-value="cID"` (`item-key` is Vuetify 2 and
 * ignored). Non-numeric ids are dropped, so a future shape change fetches
 * fewer rows instead of silently fetching none.
 */
export const toStockIds = (items: unknown[]): number[] => {
    return items
        .map((row) => ((row as { raw?: unknown })?.raw ?? row) as StockItem | undefined)
        .map((item) => item?.cID)
        .filter((id): id is number => typeof id === "number");
};

export function createCompanyQuoteLoader(deps: CompanyQuoteLoaderDeps) {
    const {runtime} = deps;

    // Visible-row fetches (onCurrentItems, the divisor refresh) supersede each
    // other, so they share one controller. The holding sweep has its own, so a
    // page click or sort does not abort the loading of the other holding pages
    // (the depot chip sums them all).
    let onlineLoadController: AbortController | null = null;
    const startOnlineLoad = (): AbortSignal => {
        if (onlineLoadController) onlineLoadController.abort();
        onlineLoadController = new AbortController();
        return onlineLoadController.signal;
    };
    let sweepController: AbortController | null = null;

    /**
     * Ids of the rows the table is actually rendering right now.
     *
     * Tracked because `cCompany` and `mPortfolio` are sortable (createCompanyHeaders): Vuetify
     * paginates its own sorted view, so a positional slice of `portfolio.active` does not match what
     * the user sees after sorting.
     */
    let renderedStockIds: number[] = [];

    /**
     * Whether `onCurrentItems` has already seen an emit. Not the same as an empty `renderedStockIds`,
     * which is also what an emit with zero rows leaves behind. See the note in `onCurrentItems`.
     */
    let hasLoadedOnce = false;

    /** Ids the latest holding sweep planned to fetch — see `onCurrentItems`. */
    let sweptStockIds: ReadonlySet<number> = new Set();

    /**
     * Stocks whose latest visible fetch has not ended yet, or was aborted. An aborted fetch had already
     * claimed its stocks away from a running holding sweep, so nobody writes their quotes any more: the
     * next visible fetch that does end catches up on them (`finishVisible`). Holdings that appeared
     * while the view is open wait here too (`onHoldingsAdded`).
     */
    const unfinishedIds = new Set<number>();

    /** Number of visible fetches that have not ended; the latest of them catches up at its end. */
    let visibleFetches = 0;

    /** Whether the holding pages still await their sweep after a divisor change. */
    let isDivisorSweepDue = false;

    /**
     * Runs one visible-rows fetch under the shared controller (a newer one
     * aborts it), bracketed with both loading flags, like the sweep:
     * `TitleBar` hides its depot chip on `runtime.isDownloading`, so the chip
     * must not show a total mid-recalculation during a page change.
     *
     * @returns The signal it ran under, so a caller can tell whether it was superseded
     */
    const refreshVisible = async (stockIds: number[], context: string): Promise<AbortSignal> => {
        runtime.beginDownload();
        runtime.beginStockLoading();
        const signal = startOnlineLoad();
        visibleFetches += 1;
        stockIds.forEach((id) => unfinishedIds.add(id));
        try {
            await deps.refreshOnlineData(runtime.stocksPage, {signal, stockIds});
        } catch (err) {
            if (!isAbortError(err)) await deps.reportError(err, context);
        } finally {
            visibleFetches -= 1;
            if (!signal.aborted) stockIds.forEach((id) => unfinishedIds.delete(id));
            runtime.endStockLoading();
            runtime.endDownload();
        }
        return signal;
    };

    /**
     * Fetches quotes for every holding page's stocks that aren't fresh (`planHoldingSweep` decides
     * which), under the sweep's own controller; a newer sweep supersedes an older one. The pages are
     * fetched in parallel.
     *
     * Always from page 1, not from the remembered `runtime.stocksPage`: that value outlives the view,
     * while `records.init` (account switch, import, reset) re-seeds every quote with 0. Starting at
     * page 2 would leave page 1, the largest holdings, without quotes and out of the depot total.
     *
     * The pages are positional slices of `portfolio.active`, the table's pages only while it is
     * unsorted, which is why `onCurrentItems` owns refetching the rows actually on screen.
     */
    const sweepHoldingPages = async (): Promise<void> => {
        runtime.beginDownload();
        runtime.beginStockLoading();
        sweepController?.abort();
        sweepController = new AbortController();
        const signal = sweepController.signal;
        try {
            const requests = planHoldingSweep(
                deps.getActiveItems(),
                deps.getStocksPerPage(),
                1,
                (id) => runtime.isStockFresh(id, CACHE_POLICY.ONLINE_RATES_MAX_AGE_MS)
            );
            // Recorded before the first await, so the table's first emit
            // (which arrives after the mount hook has started this sweep) sees it.
            sweptStockIds = new Set(requests.flatMap((request) => request.stockIds));
            await Promise.all(
                requests.map(({page, stockIds}) => deps.loadOnlineData(page, {signal, stockIds}))
            );
        } catch (err) {
            if (!isAbortError(err)) await deps.reportError(err, "loadRequiredPages");
        } finally {
            runtime.endStockLoading();
            runtime.endDownload();
        }
    };

    /**
     * Runs after every visible fetch and loads what superseded ones left behind, or the depot chip
     * would sum holdings without a quote or with one converted at the old rates: the sweep a divisor
     * change asked for, or else the holdings in `unfinishedIds`. Does nothing if this fetch was itself
     * superseded, because the newer one ends here too.
     *
     * Only what was left behind, not a sweep each time: one minute after the last load no stock is
     * fresh, and every page change would fetch all holdings again.
     *
     * @param signal - The signal the visible fetch ran under
     */
    const finishVisible = async (signal: AbortSignal): Promise<void> => {
        if (signal.aborted) return;
        if (isDivisorSweepDue) {
            isDivisorSweepDue = false;
            unfinishedIds.clear();
            await sweepHoldingPages();
            return;
        }
        await loadLeftBehind();
    };

    /** Loads the holdings in `unfinishedIds` that have no fresh quote. */
    const loadLeftBehind = async (): Promise<void> => {
        const leftBehind = deps.getActiveItems()
            .filter((stock) => (stock.mPortfolio ?? 0) >= PORTFOLIO.MINIMUM_THRESHOLD)
            .map((stock) => stock.cID as number)
            .filter((id) =>
                unfinishedIds.has(id) &&
                !runtime.isStockFresh(id, CACHE_POLICY.ONLINE_RATES_MAX_AGE_MS)
            );
        if (leftBehind.length > 0) {
            await finishVisible(await refreshVisible(leftBehind, "onCurrentItems"));
        }
    };

    /**
     * Handler for the table's `update:current-items` — a page navigation, a
     * re-sort, or an items-per-page change. Comparing IDS rather than array
     * identity is what keeps this from looping: writing a fetched quote mutates
     * a stock, which recomputes `portfolio.active` and re-emits this event with
     * a new array but the same ids, so no second fetch is triggered.
     */
    const onCurrentItems = async (items: unknown[]): Promise<void> => {
        const next = toStockIds(items);
        if (sameIds(next, renderedStockIds)) return;

        renderedStockIds = next;

        // The mount sweep loads every page holding stock, so the first emit must not double-fetch what
        // it covers. It does NOT cover a page with no holdings: `runtime.stocksPage` outlives this
        // view, so the first page shown can be a watchlist-only one. The first emit therefore fetches
        // the rendered rows the sweep left out, unless they are still fresh.
        //
        // Gated on `hasLoadedOnce`, NOT on `renderedStockIds.length === 0`, which is also true after
        // an emit with zero rows. That happens when an account's stocks are ALL faded out and the user
        // fades one in: nothing else fetches that stock's quote.
        const isFirstEmit = !hasLoadedOnce;
        hasLoadedOnce = true;
        if (next.length === 0) return;
        if (isFirstEmit) {
            const uncovered = next.filter(
                (id) =>
                    !sweptStockIds.has(id) &&
                    !runtime.isStockFresh(id, CACHE_POLICY.ONLINE_RATES_MAX_AGE_MS)
            );
            if (uncovered.length > 0) {
                await finishVisible(await refreshVisible(uncovered, "onCurrentItems"));
            }
            return;
        }

        // The rows changed, so they are fetched regardless of freshness: a
        // quote's freshness only lets the holding sweep skip it, never this path.
        await finishVisible(await refreshVisible(next, "onCurrentItems"));
    };

    /**
     * Re-fetches the rendered rows, then sweeps the other holding pages, after the FX divisors
     * (`runtime.curUsd`/`curEur`) changed while the view stays mounted. `CompanyContent` calls it from
     * its divisor `watch`, which says why that trigger is needed at all.
     *
     * Only once the view has already loaded something, like `onCurrentItems`: there must be something
     * rendered to refresh.
     *
     * The first load of the rates needs no re-fetch either. The quotes fetched meanwhile are still
     * waiting for it and are converted with the new divisors, unless a clear (an edited account
     * currency, a new provider) took their claims, in which case they will be discarded.
     */
    const onDivisorsChanged = async (): Promise<void> => {
        if (!hasLoadedOnce || renderedStockIds.length === 0) return;
        if (runtime.isExternalDataPending && renderedStockIds.every(runtime.isStockClaimed)) return;

        // Every other holding page still carries quotes converted with the old divisors, or none at
        // all after a provider change away from "none", and the depot chip sums them all. Run after
        // the visible refresh, so the stocks it just marked fresh are skipped rather than fetched
        // twice; if a newer visible fetch supersedes this one, the sweep follows that one instead.
        isDivisorSweepDue = true;
        await finishVisible(await refreshVisible(renderedStockIds, "curUsdCurEurWatcher"));
    };

    /**
     * Loads the quotes of stocks that became holdings while the view is open: an undo offered on the
     * home view can bring back a booking or a whole account here. The table fetches only the rows it
     * shows, so the others would be missing from the depot total.
     *
     * Stocks some fetch has claimed are left to it, and a visible fetch still running loads the rest
     * when it ends.
     */
    const onHoldingsAdded = async (stockIds: readonly number[]): Promise<void> => {
        stockIds
            .filter((id) => !runtime.isStockClaimed(id))
            .forEach((id) => unfinishedIds.add(id));
        if (visibleFetches === 0) await loadLeftBehind();
    };

    /** Cancels everything in flight; for the component's unmount. */
    const dispose = (): void => {
        onlineLoadController?.abort();
        sweepController?.abort();
    };

    return {sweepHoldingPages, onCurrentItems, onDivisorsChanged, onHoldingsAdded, dispose};
}
