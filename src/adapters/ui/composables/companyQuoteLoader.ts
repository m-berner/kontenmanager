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
 * Extracted from the SFC purely so it can be tested (a `<script setup>` block
 * is not importable); the component keeps only the Vue wiring — the divisor
 * `watch`, the lifecycle hooks and the page clamp. Its dependencies are
 * injected, so the tests drive it with plain fakes. See
 * `tests/unit/adapters/ui/composables/companyQuoteLoader.test.ts`.
 *
 * Not a `use*` composable: it holds no reactive state and calls no Vue API.
 * `renderedStockIds`/`hasLoadedOnce` used to be refs, but nothing rendered them.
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
        isStockFresh: (_stockId: number, _maxAgeMs: number) => boolean;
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
 * Vuetify does **not** emit the items that were passed in. `usePaginatedItems`
 * emits a slice of its internal `DataTableItem` wrappers —
 * `{type, key, index, value, selectable, columns, raw}` — and the original row
 * lives on `.raw`; VDataTable itself does `.map(item => item.raw)` wherever it
 * exposes rows to slots. Reading `item.cID` off the wrapper therefore yielded
 * `undefined` for every row, and that failed *quietly* in the worst possible
 * way: `[undefined × 10]` compares equal to the previous `[undefined × 10]`, so
 * `sameIds` reported "same rows" on every page change and `onCurrentItems`
 * returned without fetching anything. Only the mount sweep loaded quotes, and
 * that one skips pages with no holdings — which, because `portfolio.active`
 * sorts holdings first, is exactly the later pages. The visible symptom was
 * quotes on the first pages and permanently blank price columns on the rest.
 *
 * `key` and `value` used to be no substitute either: both derive from the
 * `item-value` prop, and the table set `item-key="cID"` — a **Vuetify 2** prop
 * that Vuetify 3 ignores entirely — so `item-value` was never set and they were
 * `undefined` too. That is now fixed at the source (`item-value="cID"`), which
 * also gives Vue a stable row key for list diffing instead of the positional
 * fallback.
 *
 * The `.raw ?? row` unwrapping below is deliberately KEPT. It is now
 * belt-and-braces rather than load-bearing, and it costs one `??`: the handler
 * is typed `unknown[]` because Vuetify's emitted shape is a version detail, and
 * reading `cID` off whichever shape arrives is what makes this correct under
 * both. Non-numeric ids are dropped rather than passed on as `undefined`, so a
 * future shape change fetches fewer rows instead of silently fetching none.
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
    // other, so they share one controller. The holding sweep has its own: it
    // used to share this one, so a page click or a sort while the sweep was
    // running aborted the load of all the OTHER holding pages, and the depot
    // chip silently summed only the pages that had finished.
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
     * aborts it), bracketed with both loading flags.
     *
     * Both flag pairs, matching the sweep. The visible path used to raise only
     * `isStockLoading`, so the two routes into the same fetch reported
     * themselves differently: `TitleBar` gates its depot chip on
     * `!runtime.isDownloading`, and the chip therefore vanished during the
     * initial sweep but stayed up — showing a total mid-recalculation — during
     * every page change and re-sort.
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
     * view has already loaded something. Boot's Phase 3 (and any FX refresh
     * before the component ever mounted) writes these divisors too, and must
     * not trigger a fetch before there is anything rendered to refresh.
     */
    const onDivisorsChanged = async (): Promise<void> => {
        if (!hasLoadedOnce || renderedStockIds.length === 0) return;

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
