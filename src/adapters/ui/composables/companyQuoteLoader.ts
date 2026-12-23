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

import {CACHE_POLICY} from "@/domain/constants";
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
 * also sets `item-value="cID"` (Vuetify 3; `item-key` is Vuetify 2 and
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
     * Tracked because `cCompany` and `mPortfolio` are sortable
     * (createCompanyHeaders), so Vuetify paginates its own sorted view and a
     * positional slice of `portfolio.active` stops matching what the user sees
     * the moment they sort.
     */
    let renderedStockIds: number[] = [];

    /**
     * Whether `onCurrentItems` has already seen an emit.
     *
     * Says what "is this the first render?" means, instead of inferring it from
     * `renderedStockIds` having been empty — which is also true after any emit
     * that rendered zero rows. See the note in `onCurrentItems`.
     */
    let hasLoadedOnce = false;

    /** Ids the latest holding sweep planned to fetch — see `onCurrentItems`. */
    let sweptStockIds: ReadonlySet<number> = new Set();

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
        try {
            await deps.refreshOnlineData(runtime.stocksPage, {signal, stockIds});
        } catch (err) {
            if (!isAbortError(err)) await deps.reportError(err, context);
        } finally {
            runtime.endStockLoading();
            runtime.endDownload();
        }
        return signal;
    };

    /**
     * Fetches quotes for every holding page's stocks that aren't fresh
     * (`planHoldingSweep` decides which), under the sweep's own controller; a
     * newer sweep supersedes an older one. The pages are fetched in parallel.
     *
     * From page 1, not from the remembered `runtime.stocksPage`, and with no
     * gate on that page: the value outlives the view, while `records.init`
     * (account switch, import, reset) re-seeds every quote with 0. Starting at
     * a remembered page 2 left page 1 — the largest holdings, `portfolio.active`
     * sorts by holding size — unquoted, and the depot chip without them.
     *
     * The pages are positional slices of `portfolio.active`, the table's pages
     * only while it is unsorted — which is why `onCurrentItems` owns refetching
     * the rows actually on screen.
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

        // The mount sweep loads every page holding stock, so the first emit
        // must not double-fetch what it covers. It does NOT cover a page with
        // no holdings: `runtime.stocksPage` outlives this view, and after an
        // account switch or import (`records.init` re-seeds every quote with
        // 0) a remembered watchlist-only page was fetched by neither path and
        // showed 0 prices. So the first emit fetches the rendered rows the
        // sweep left out, unless they are still fresh.
        //
        // Gated on a dedicated `hasLoadedOnce` flag, NOT on
        // `renderedStockIds.length === 0`. That test derived "is this the first
        // emit" from the *previous* row set being empty, which is true in two
        // different situations — and only one of them is the first emit. The
        // other: the table renders zero rows, so `renderedStockIds` is assigned
        // `[]` and the handler returns; the next emit brings real rows,
        // `sameIds` is false so it proceeds, and the flag recomputes as `true`,
        // returning without fetching. Those rows never got quotes from this path.
        //
        // The live trigger is an account whose stocks are ALL faded out —
        // `portfolio.active` filters `cFadeOut === 0`, so `active` is `[]` — and
        // the user un-fades one. `FadeInStock` doesn't call `refreshOnlineData`,
        // and `updateStockUsecase`'s `clearStocksPages()` invalidates the
        // freshness marker without triggering a fetch, so nothing else covered
        // it: that stock showed no quote until the user changed page or
        // refreshed manually.
        const isFirstEmit = !hasLoadedOnce;
        hasLoadedOnce = true;
        if (next.length === 0) return;
        if (isFirstEmit) {
            const uncovered = next.filter(
                (id) =>
                    !sweptStockIds.has(id) &&
                    !runtime.isStockFresh(id, CACHE_POLICY.ONLINE_RATES_MAX_AGE_MS)
            );
            if (uncovered.length > 0) await refreshVisible(uncovered, "onCurrentItems");
            return;
        }

        // The rows changed, so they are fetched regardless of freshness: a
        // quote's freshness only lets the holding sweep skip it, never this path.
        await refreshVisible(next, "onCurrentItems");
    };

    /**
     * Re-fetches the rendered rows, then sweeps the other holding pages, after
     * the FX divisors (`runtime.curUsd`/`curEur`) changed while the view stays
     * mounted. `CompanyContent` calls it from its divisor `watch`, which says
     * why that trigger is needed at all.
     *
     * Gated the same way `onCurrentItems` gates its own re-fetch: only once the
     * view has already loaded something: there must be something rendered to
     * refresh.
     *
     * The first load of the rates needs no re-fetch either. The quotes fetched
     * meanwhile are still waiting for it and are converted with the new
     * divisors, unless a clear (an edited account currency, a new provider)
     * took their claims, in which case they will be discarded.
     */
    const onDivisorsChanged = async (): Promise<void> => {
        if (!hasLoadedOnce || renderedStockIds.length === 0) return;
        if (runtime.isExternalDataPending && renderedStockIds.every(runtime.isStockClaimed)) return;

        const signal = await refreshVisible(renderedStockIds, "curUsdCurEurWatcher");
        // Every other holding page still carries quotes converted with the old
        // divisors — or none at all after a provider change away from "none" —
        // and the depot chip sums them all. Re-fetching only the rows on screen
        // left that total wrong until each page was visited. Run after the
        // visible refresh, so the stocks it just marked fresh are skipped rather
        // than fetched twice; skipped entirely if a newer visible fetch
        // superseded this one, since that one's own trigger handles the rest.
        if (!signal.aborted) await sweepHoldingPages();
    };

    /** Cancels everything in flight; for the component's unmount. */
    const dispose = (): void => {
        onlineLoadController?.abort();
        sweepController?.abort();
    };

    return {sweepHoldingPages, onCurrentItems, onDivisorsChanged, dispose};
}
