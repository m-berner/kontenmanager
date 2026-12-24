/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {watch} from "vue";

import {CURRENCIES, DATE} from "@/domain/constants";
import {resolveDisplayCurrency} from "@/domain/logic";
import type {NumberStringPair, OnlineStorageData, StockItem} from "@/domain/types";
import {isoDate, isValidISODate, log, toNumber, utcDate} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import {useAccountsStore} from "@/adapters/ui/stores/accounts";
import {usePortfolioStore} from "@/adapters/ui/stores/portfolio";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {useStocksStore} from "@/adapters/ui/stores/stocks";

const ASK_DATE_INTERVAL = 7;
const MILLISECONDS_PER_DAY = 86400000;

type TFunction = (_key: string, _params?: Record<string, unknown>) => string;

/**
 * Composable that handles online market-data loading for the portfolio view.
 *
 * Owns:
 * - Fetching min/rate/max and date data per page
 * - Writing fetched values back to the stock store
 * - Persisting fetched meeting/quarter dates and the cAskDates re-fetch throttle
 *
 * Not owned here: cache invalidation when the provider setting changes. That
 * lives in `AppIndex.vue`, which watches `settings.service`.
 *
 * Callers supply AbortSignal support for cancellation on unmount/navigation.
 */
/**
 * Reads one of a stock's ISO date columns as a timestamp, treating anything
 * unparseable as the epoch (i.e. "long overdue").
 *
 * `utcDate()` is strict: it THROWS for a non-empty, non-ISO string and returns
 * NaN for "". Nothing constrains these columns to ISO on read (a backup can
 * carry "15.03.2024"), and a throw would abort the whole page's refresh while
 * NaN would block the stock's date re-fetch forever (`NaN < now` is false).
 * The epoch fallback matches `DATE.ISO` ("1970-01-01"), the app's "no date
 * known / due for refresh" sentinel.
 */
function toTimestamp(iso: string): number {
    return isValidISODate(iso) ? utcDate(iso).getTime() : DATE.ZERO_TIME;
}

/**
 * @param t - Translation function, passed in rather than resolved via
 * `useI18n()` here: this composable is also invoked from
 * `useHeaderBarActions.ts`, a plain composable (not a component's own
 * `setup()`) that already receives `t` from ITS caller for the same reason —
 * see that file's own parameter. Accepting it as a parameter keeps this
 * composable callable from any of those contexts without special-casing one.
 */
export function useOnlineStockData(t: TFunction) {
    const {fetchAdapter, storageAdapter, alertAdapter, repositories} = useAdapters();
    const portfolio = usePortfolioStore();
    const stocks = useStocksStore();
    const accounts = useAccountsStore();
    const runtime = useRuntimeStore();
    const settings = useSettingsStore();

    /**
     * Resolves which stocks a load call should fetch.
     *
     * `stockIds` (when supplied) wins over the positional slice. The slice assumes the table renders
     * `portfolio.active` in its own order, but `cCompany` and `mPortfolio` are sortable and Vuetify
     * paginates its OWN sorted view. Callers that know which stocks they want pass their ids.
     */
    function resolvePageStocks(page: number, stockIds?: number[]): StockItem[] {
        if (stockIds && stockIds.length > 0) {
            const byId = new Map(portfolio.active.map((s) => [s.cID as number, s]));
            return stockIds
                .map((id) => byId.get(id))
                .filter((s): s is StockItem => s !== undefined);
        }
        const startIndex = (page - 1) * settings.stocksPerPage;
        return portfolio.active.slice(startIndex, startIndex + settings.stocksPerPage);
    }

    /** The USD or EUR rate loaded for the whole app, or undefined for another currency or a missing rate. */
    function baseDivisor(cur: string): number | undefined {
        const rate = cur === CURRENCIES.USD ? runtime.curUsd : cur === CURRENCIES.EUR ? runtime.curEur : 0;
        return rate > 0 ? rate : undefined;
    }

    /**
     * Divisors for the quote currencies `baseDivisor` has none for (any other
     * than USD/EUR, and those two while their rate is missing), keyed by quote currency: the `${targetCur}${quoteCur}` rate, the same
     * shape as `curUsd`/`curEur` (units of the quote currency per unit of the
     * account currency).
     *
     * Fetched per load rather than kept in the runtime store:
     * `fetchExchangesData` goes through the HTTP cache, which already owns
     * freshness, and keying by the full pair means an account switch can never
     * reuse a rate computed for the previous account's currency. A pair that
     * fails stays absent instead of failing the whole load; the caller then
     * keeps the previous prices of its stocks.
     */
    async function fetchOtherDivisors(
        targetCur: string,
        quoteCurrencies: string[],
        signal?: AbortSignal
    ): Promise<Map<string, number>> {
        const divisors = new Map<string, number>();
        const needed = [...new Set(quoteCurrencies)].filter((cur) =>
            /^[A-Z]{3}$/.test(cur) &&
            cur !== targetCur &&
            baseDivisor(cur) === undefined
        );
        if (needed.length === 0 || !/^[A-Z]{3}$/.test(targetCur)) return divisors;

        try {
            const rates = await fetchAdapter.fetchExchangesData(
                needed.map((cur) => `${targetCur}${cur}`),
                {signal}
            );
            for (const {key, value} of rates) {
                if (Number.isFinite(value) && value > 0) divisors.set(key.substring(3, 6), value);
            }
        } catch (err) {
            log("COMPOSABLES useOnlineStockData: other-currency rates failed", err, "warn");
        }
        const missing = needed.filter((cur) => !divisors.has(cur));
        if (missing.length > 0) {
            log(
                "COMPOSABLES useOnlineStockData: no rate for these quote currencies, prices not updated",
                {targetCur, missing},
                "warn"
            );
        }
        return divisors;
    }

    /** Resolves once no load of the exchange rates is running, or `signal` aborts. */
    function exchangeRatesSettled(signal?: AbortSignal): Promise<void> {
        return new Promise((resolve) => {
            const isPending = () => runtime.isExternalDataPending || runtime.areRatesPending;
            if (!isPending() || signal?.aborted) return resolve();
            const done = (): void => {
                stop();
                signal?.removeEventListener("abort", done);
                resolve();
            };
            const stop = watch(isPending, (pending) => {
                if (!pending) done();
            }, {flush: "sync"});
            signal?.addEventListener("abort", done);
        });
    }

    async function loadOnlineData(
        page: number,
        options?: { signal?: AbortSignal; stockIds?: number[] }
    ): Promise<void> {
        log("COMPOSABLES useOnlineStockData: loadOnlineData");
        const {getStorage} = storageAdapter();

        const isin: OnlineStorageData[] = [];
        const isinDates: NumberStringPair[] = [];

        if (portfolio.active.length === 0) return;

        const pageStocks = resolvePageStocks(page, options?.stockIds);

        // Claim these stocks for this call before any await: if a newer call
        // covering one of them starts (from this or another caller) before this
        // one's fetch resolves, this call's write-back skips that stock instead
        // of overwriting fresher data that already landed. Per stock, not per
        // page number: the holding sweep's default-order page and the table's
        // sorted page share a number but not their stocks.
        const generation = runtime.claimStocks(pageStocks.map((s) => s.cID as number));
        const owns = (stock: StockItem): boolean =>
            runtime.isStockClaimCurrent(stock.cID as number, generation);

        // The caller named rows explicitly, but none of them resolves, e.g. because its ids are
        // `undefined`. That is a bug in the caller, so say so instead of staying silent. Bail out
        // without marking the rows loaded, so a later attempt is still allowed.
        if (options?.stockIds && options.stockIds.length > 0 && pageStocks.length === 0) {
            log(
                "COMPOSABLES useOnlineStockData: requested stock ids resolved to no stocks",
                {page, stockIds: options.stockIds},
                "warn"
            );
            return;
        }

        // Stocks with no ISIN are dropped before anything is requested for them. A blank `cISIN` would
        // query the provider with an empty search, fail, and raise a **non-dismissing** alert on every
        // refresh of that page. The form requires an ISIN, but a backup may carry a stock without one.
        //
        // Filtered AFTER the `stockIds` bail-out above, deliberately: that check is about ids that
        // resolve to nothing, not about stocks with nothing to fetch.
        //
        // Everything downstream must use this list, not `pageStocks`: `minRateMaxResponse.data[i]` is
        // indexed **positionally** against the request list, or every quote lands on the wrong stock.
        const quotableStocks = pageStocks.filter((s) => (s.cISIN ?? "").trim() !== "");

        if (quotableStocks.length === 0) {
            // Marked as loaded rather than left open: there is nothing to fetch
            // for this page, so retrying in a minute would find the same
            // nothing. This differs from the bail-out above, which does NOT mark
            // — there, a later attempt could legitimately succeed.
            log(
                "COMPOSABLES useOnlineStockData: no stock on this page has an ISIN",
                {page, pageStocks: pageStocks.length},
                "warn"
            );
            runtime.markStocksLoaded(pageStocks.map((s) => s.cID as number));
            return;
        }

        const now = Date.now();

        for (const stock of quotableStocks) {
            const id = stock.cID as number;
            isin.push({id, isin: stock.cISIN, min: "0", rate: "0", max: "0", cur: ""});

            const meetingTime = toTimestamp(stock.cMeetingDay);
            const quarterTime = toTimestamp(stock.cQuarterDay);
            const askTime = toTimestamp(stock.cAskDates);

            // "Deactivated" means no request may name the user's stocks, so it
            // covers the dates too, although their source is not the provider.
            if (settings.service !== "none" && (meetingTime < now || quarterTime < now) && askTime < now) {
                isinDates.push({key: id, value: stock.cISIN});
            }
        }

        const [minRateMaxResponse, dateResponse] = await Promise.all([
            fetchAdapter.fetchMinRateMaxData(isin, getStorage, {signal: options?.signal}),
            fetchAdapter.fetchDateData(isinDates, {signal: options?.signal})
        ]);

        // Every stock superseded by a newer call (or cleared): nothing to
        // write, and nothing to report — the newer call reports for itself.
        if (!quotableStocks.some(owns)) {
            await reloadCleared(page, quotableStocks, options?.signal);
            return;
        }

        // Only the failures among stocks this call still owns: a superseded
        // stock's failure belongs to the newer call, which reports its own.
        const failedIsins = minRateMaxResponse.failedIsins.filter((isinCode) =>
            quotableStocks.some((s) => s.cISIN === isinCode && owns(s))
        );
        if (failedIsins.length > 0) {
            const companies = quotableStocks
                .filter((s) => failedIsins.includes(s.cISIN))
                .map((s) => s.cCompany);
            const names = companies.length > 0
                ? companies.join(", ")
                : failedIsins.join(", ");
            await alertAdapter.feedbackInfo(
                t("composables.useOnlineStockData.title"),
                t("composables.useOnlineStockData.messages.fetchFailed", {names}),
                {duration: null}
            );

            // A newer call may have claimed some of these stocks while this
            // one was showing the alert; the write-back below re-checks each
            // stock, so it cannot clobber that newer call's fresher data.
        }

        // The quotes are here, but right after the start or a currency change the
        // rates to convert them with may not be.
        await exchangeRatesSettled(options?.signal);

        const datesToPersist: StockItem[] = [];

        // The ACTIVE ACCOUNT's currency, not one derived from the browser locale: a user's UI language
        // does not tell you what currency their holdings are in. `resolveDisplayCurrency` is shared
        // with `currencySync` (which formats) and `appAdapter` (which fetches the rate), so the
        // conversion target and the printed symbol cannot drift apart.
        const targetCur = resolveDisplayCurrency(
            accounts.items,
            settings.activeAccountId,
            settings.currency
        );

        // When the provider couldn't detect a currency, fall back to inferring
        // USD for US-domiciled securities (ISIN prefix "US").
        const quoteCurrencyOf = (stock: StockItem, cur: string | undefined): string =>
            cur || (stock.cISIN?.startsWith("US") ? CURRENCIES.USD : "");

        const otherDivisors = await fetchOtherDivisors(
            targetCur,
            quotableStocks.map((stock, i) => quoteCurrencyOf(stock, minRateMaxResponse.data[i]?.cur)),
            options?.signal
        );
        // fetchExchangesData settles per code and so returns [] on abort instead of throwing. Going on
        // would report every non-USD/EUR quote as having no rate.
        // Same AbortError the quote fetch above throws.
        if (options?.signal?.aborted) {
            const err = new Error("Aborted");
            err.name = "AbortError";
            throw err;
        }

        /** Companies whose quote has no exchange rate to convert it with. */
        const unconvertible: string[] = [];
        /** Companies whose quote names no currency the app knows and is therefore taken as euros. */
        const assumedEuro: string[] = [];

        // `quotableStocks`, not `pageStocks` — see the note at the filter: `i`
        // indexes `minRateMaxResponse.data`, which was built from this array.
        quotableStocks.forEach((stock, i) => {
            // Claimed by a newer call (or cleared) meanwhile: its data wins.
            if (!owns(stock)) return;
            const stockToUpdate = stocks.getById(stock.cID as number);
            if (!stockToUpdate) return;

            // Price and date data come from two independent fetches; a failed price
            // fetch for this stock must not also discard its already-fetched date data.
            const data = minRateMaxResponse.data[i];
            if (data) {
                const stockCur = quoteCurrencyOf(stock, data.cur);

                const divisor: number | undefined =
                    !stockCur || stockCur === targetCur
                        ? 1
                        : baseDivisor(stockCur) ?? otherDivisors.get(stockCur);

                if (divisor === undefined) {
                    // 150 HKD must not show, and count in the depot total, as 150 EUR: the previous
                    // prices stay, and the message below names the company.
                    unconvertible.push(stock.cCompany);
                } else {
                    // Pinned to "en": every provider already normalizes to a dot decimal, so
                    // re-detecting the format here could only misread it (e.g. a leftover
                    // "33.30 / 33,40" taken as German is 3330).
                    stockToUpdate.mMin = toNumber(data.min, {locale: "en"}) / divisor;
                    stockToUpdate.mValue = toNumber(data.rate, {locale: "en"}) / divisor;
                    stockToUpdate.mMax = toNumber(data.max, {locale: "en"}) / divisor;
                    if (data.isCurrencyAssumed) assumedEuro.push(stock.cCompany);
                }
                // mChange is deliberately NOT written here. It is derived,
                // not fetched: `portfolio.active` — the getter CompanyContent
                // actually renders — recomputes it on every evaluation from
                // mValue, mPortfolio and mInvest, so any value written into the
                // leaf store is overwritten before it is ever read. Worse, the
                // writing used this page slice's *copies* of mPortfolio/mInvest
                // while the getter derives them fresh, so the two formulas could
                // disagree. One source of truth: the getter.
            }

            const dateData = dateResponse.find((d) => d.key === stock.cID);
            if (dateData) {
                // A 0 means the page had no such row. Dates are re-fetched when
                // EITHER one is past, so a 0 must not overwrite the other, still
                // valid future date (e.g. the next quarterly date is listed but
                // the AGM not yet announced). A stored date that is still ahead
                // is kept; only a past or invalid one is cleared.
                const fetchedOrKept = (fetched: number, stored: string): string => {
                    if (fetched > 0) return isoDate(fetched);
                    return isValidISODate(stored) && utcDate(stored).getTime() > now
                        ? stored
                        : DATE.ISO;
                };
                stockToUpdate.cMeetingDay = fetchedOrKept(dateData.value.gm, stockToUpdate.cMeetingDay);
                stockToUpdate.cQuarterDay = fetchedOrKept(dateData.value.qf, stockToUpdate.cQuarterDay);
                stockToUpdate.cAskDates = isoDate(now + ASK_DATE_INTERVAL * MILLISECONDS_PER_DAY);
                datesToPersist.push(stockToUpdate);
            }
        });

        // Unlike the m* price fields, cMeetingDay/cQuarterDay/cAskDates are persisted columns. Kept
        // only in the store, cAskDates, the "don't re-fetch this stock's dates for 7 days" throttle,
        // would be lost on every reload.
        //
        // Only the three date columns are written (repositories.stocks.updateDates merges them into
        // the row as stored), never this whole in-memory copy: a full-record save could revert a
        // concurrent edit or bring a deleted stock back. Failures are logged, not surfaced: the dates
        // are correct in memory for this session, and a write failure must not break the price
        // refresh.
        if (datesToPersist.length > 0) {
            const persisted = await Promise.allSettled(
                datesToPersist.map((stock) =>
                    repositories.stocks.updateDates(stock.cID as number, stock.cISIN ?? "", {
                        cMeetingDay: stock.cMeetingDay,
                        cQuarterDay: stock.cQuarterDay,
                        cAskDates: stock.cAskDates
                    })
                )
            );
            for (const result of persisted) {
                if (result.status === "rejected") {
                    log(
                        "COMPOSABLES useOnlineStockData: failed to persist fetched dates",
                        result.reason,
                        "warn"
                    );
                }
            }
        }

        // Re-checked after the persistence await: if the account was switched
        // (clearStocksPages) meanwhile, marking these stocks fresh would make
        // the next load skip them. Only the stocks this call still owns are
        // marked — the rest are a newer call's to mark.
        runtime.markStocksLoaded(
            quotableStocks.filter(owns).map((s) => s.cID as number)
        );

        if (unconvertible.length > 0) {
            await alertAdapter.feedbackInfo(
                t("composables.useOnlineStockData.title"),
                t("composables.useOnlineStockData.messages.rateMissing", {names: unconvertible.join(", ")}),
                {duration: null}
            );
        }

        if (assumedEuro.length > 0) {
            await alertAdapter.feedbackInfo(
                t("composables.useOnlineStockData.title"),
                t("composables.useOnlineStockData.messages.currencyAssumed", {names: assumedEuro.join(", ")}),
                {duration: null}
            );
        }

        await reloadCleared(page, quotableStocks, options?.signal);
    }

    /**
     * Loads those of `requested` again whose claim `clearStocksPages` removed during their load. Its
     * callers (a stock edit, another page size, new rates) only mean "outdated": they start no load, so
     * a discarded quote would stay missing, and out of the depot total. A stock a newer load claimed is
     * left to that load, and one no longer shown is dropped.
     */
    async function reloadCleared(
        page: number,
        requested: StockItem[],
        signal?: AbortSignal
    ): Promise<void> {
        if (signal?.aborted) return;
        const shown = new Set(portfolio.active.map((s) => s.cID));
        const cleared = requested
            .map((s) => s.cID as number)
            .filter((id) => shown.has(id) && !runtime.isStockClaimed(id));
        if (cleared.length > 0) await loadOnlineData(page, {signal, stockIds: cleared});
    }

    async function refreshOnlineData(
        page: number,
        options?: { signal?: AbortSignal; stockIds?: number[] }
    ): Promise<void> {
        // No marker to invalidate first: `loadOnlineData` never skips a fresh
        // stock itself (only `CompanyContent`'s sweep consults freshness), and
        // its claim supersedes any older in-flight fetch of the same stocks.
        await loadOnlineData(page, options);
    }

    async function refreshAllOnlineData(options?: { signal?: AbortSignal }): Promise<void> {
        // Both fixed at the start: another page size or order during the run would skip stocks.
        const perPage = settings.stocksPerPage;
        const stockIds = portfolio.active.map((s) => s.cID as number);
        runtime.clearStocksPages();
        for (let first = 0; first < stockIds.length; first += perPage) {
            if (options?.signal?.aborted) break;
            await loadOnlineData(first / perPage + 1, {
                ...options,
                stockIds: stockIds.slice(first, first + perPage)
            });
        }
    }

    return {loadOnlineData, refreshOnlineData, refreshAllOnlineData};
}
