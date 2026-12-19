/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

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
 * Owns all side effects that were previously inside the portfolio store:
 * - Fetching min/rate/max and date data per page
 * - Writing fetched values back to the stock store
 * - Persisting fetched meeting/quarter dates and the cAskDates re-fetch throttle
 *
 * NOT owned here, despite an earlier version of this comment claiming it:
 * cache invalidation when the provider setting changes. That lives in
 * `AppIndex.vue`, which watches `settings.service` (alongside `activeAccountId`
 * and `stocksPerPage`) and calls `runtime.clearStocksPages()` +
 * `fetchAdapter.clearCache()`. There is no `settings` watcher in this file —
 * pointing at the wrong module is how a future edit either duplicates that
 * watcher here or deletes the real one believing it redundant.
 *
 * Callers supply AbortSignal support for cancellation on unmount/navigation.
 */
/**
 * Reads one of a stock's ISO date columns as a timestamp, treating anything
 * unparseable as the epoch (i.e. "long overdue").
 *
 * `utcDate()` is deliberately strict: it THROWS an AppError for a non-empty,
 * non-ISO string and returns an Invalid Date (NaN) for "". Neither is safe to
 * call raw here, because nothing constrains these three columns to ISO —
 * `validateStock` runs only `normalizeString` on them (so a missing field
 * becomes ""), `validateDataIntegrity` ignores stock dates entirely, and
 * `databaseAdapter.getAccountRecords` returns raw IndexedDB rows without
 * re-validating on read. A backup carrying e.g. "15.03.2024" therefore used to
 * throw on the FIRST stock of the page, aborting the whole page's quote refresh
 * before a single fetch was issued; a missing `cAskDates` produced NaN, and
 * `NaN < now` is false, so that stock's meeting/quarter dates were never
 * re-fetched again — silently and permanently.
 *
 * The epoch fallback matches `DATE.ISO` ("1970-01-01"), which is already this
 * app's "no date known / due for refresh" sentinel, so an unusable value now
 * means "fetch it" rather than "explode" or "never fetch it". The render-side
 * consumers (CompanyContent's isValidDate, HomeContent's isValidISODate) have
 * guarded this for a while; this path had been missed.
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
     * `stockIds` (when supplied) wins over the positional slice. The slice
     * assumes the table renders `portfolio.active` in its own order, but
     * `createCompanyHeaders` marks `cCompany` and `mPortfolio` sortable, and
     * Vuetify paginates its OWN sorted view — so after the user sorts, "page 2"
     * on screen and `portfolio.active[9..17]` are different sets of stocks, and
     * the slice fetched quotes for rows nobody was looking at. Callers that know
     * what is actually rendered pass those ids instead; callers that sweep every
     * page (refreshAllOnlineData) keep using the slice, which is correct for
     * them because they cover the whole list either way.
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

    /**
     * Divisors for quote currencies other than the two base ones (USD/EUR),
     * keyed by quote currency: the `${targetCur}${quoteCur}` rate, the same
     * shape as `curUsd`/`curEur` (units of the quote currency per unit of the
     * account currency).
     *
     * Only USD and EUR used to have a divisor; every other quote currency
     * (GBP, CHF, CAD, …) fell back to 1, so a 45 CAD quote was shown as 45 in
     * the account's currency. Fetched per load rather than kept in the
     * runtime store: `fetchExchangesData` goes through the HTTP cache, which
     * already owns freshness, and keying by the full pair means an account
     * switch can never reuse a rate computed for the previous account's
     * currency. A pair that fails stays absent, so its quotes keep the old
     * unconverted fallback instead of failing the whole load.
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
            cur !== CURRENCIES.USD &&
            cur !== CURRENCIES.EUR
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
                "COMPOSABLES useOnlineStockData: no rate for these quote currencies, shown unconverted",
                {targetCur, missing},
                "warn"
            );
        }
        return divisors;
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
        // sorted page share a number but not their stocks, and a page claim let
        // a visible refresh discard the sweep's quotes for every stock the
        // visible rows did not include.
        const generation = runtime.claimStocks(pageStocks.map((s) => s.cID as number));
        const owns = (stock: StockItem): boolean =>
            runtime.isStockClaimCurrent(stock.cID as number, generation);

        // A caller that named rows explicitly, none of which resolve, has a real
        // problem — and staying silent about it is expensive. The rest of this
        // function would still run: it fetched nothing, wrote nothing, and then
        // marked the rows loaded, so the freshness marker suppressed the next
        // attempt for a full minute while the page showed no quotes.
        // That is precisely how CompanyContent handing over Vuetify's
        // DataTableItem wrappers (every id `undefined`) stayed invisible.
        // Bail out without marking, so a later attempt is still allowed.
        if (options?.stockIds && options.stockIds.length > 0 && pageStocks.length === 0) {
            log(
                "COMPOSABLES useOnlineStockData: requested stock ids resolved to no stocks",
                {page, stockIds: options.stockIds},
                "warn"
            );
            return;
        }

        // Stocks with no ISIN are dropped before anything is requested for them.
        //
        // Without this, a blank `cISIN` still went into the request list, and
        // `fetchMinRateMaxData` built `service.QUOTE + ""` — the provider's
        // search endpoint with an empty query — fetched it, failed to parse a
        // rate, and threw. The ISIN then landed in `failedIsins`, which raises a
        // **non-dismissing** alert (`duration: null`) naming the company, on
        // *every refresh of that page*, forever.
        //
        // `isinRules` makes the add form require an ISIN, so this is reachable
        // only through a backup import — `validateStock` normalizes a missing
        // `cISIN` to `""` and nothing rejects it — but that is precisely the
        // path `StockDb.cISIN`'s optionality exists to support.
        //
        // Filtered AFTER the `stockIds` bail-out above, deliberately: that check
        // is about ids that resolve to nothing, and folding this into it would
        // log "requested stock ids resolved to no stocks" for ids that resolved
        // perfectly well and merely have nothing fetchable.
        //
        // Everything downstream must use this list, not `pageStocks`:
        // `minRateMaxResponse.data[i]` is indexed **positionally** against the
        // request list, so the write-back loop has to iterate the same array the
        // request was built from or every quote lands on the wrong stock.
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

            if ((meetingTime < now || quarterTime < now) && askTime < now) {
                isinDates.push({key: id, value: stock.cISIN});
            }
        }

        const [minRateMaxResponse, dateResponse] = await Promise.all([
            fetchAdapter.fetchMinRateMaxData(isin, getStorage, {signal: options?.signal}),
            fetchAdapter.fetchDateData(
                isinDates,
                {signal: options?.signal},
                settings.datesService === "fnet" ? "fnet" : "onvista"
            )
        ]);

        // Every stock superseded by a newer call (or cleared): nothing to
        // write, and nothing to report — the newer call reports for itself.
        if (!quotableStocks.some(owns)) return;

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

        const datesToPersist: StockItem[] = [];

        // The ACTIVE ACCOUNT's currency, not one derived from the browser
        // locale. A user's UI language does not tell you what currency
        // their holdings are denominated in — deriving it that way put
        // every eurozone user whose browser was not German onto USD. And
        // then divided their EUR quotes by the USD/EUR rate to get there.
        // `resolveDisplayCurrency` is shared with `currencySync` (which
        // formats) and `appAdapter` (which fetches the rate), so the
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
        // fetchExchangesData settles per code and so returns [] on abort
        // instead of throwing. Without this, an abort during that wait went on
        // to write every non-USD/EUR quote unconverted, over a value that was
        // already converted. Same AbortError the quote fetch above throws.
        if (options?.signal?.aborted) {
            const err = new Error("Aborted");
            err.name = "AbortError";
            throw err;
        }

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

                const rawDivisor =
                    !stockCur || stockCur === targetCur
                        ? 1
                        : stockCur === CURRENCIES.USD
                            ? runtime.curUsd
                            : stockCur === CURRENCIES.EUR
                                ? runtime.curEur
                                : otherDivisors.get(stockCur) ?? 1;
                const divisor = rawDivisor > 0 ? rawDivisor : 1;

                // Pinned to "en": every provider already normalizes to a dot
                // decimal, so re-detecting the format here could only misread
                // it (e.g. a leftover "33.30 / 33,40" was taken as German and
                // parsed as 3330).
                stockToUpdate.mMin = toNumber(data.min, {locale: "en"}) / divisor;
                stockToUpdate.mValue = toNumber(data.rate, {locale: "en"}) / divisor;
                stockToUpdate.mMax = toNumber(data.max, {locale: "en"}) / divisor;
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
                // EITHER one is past, so a 0 used to overwrite the other, still
                // valid future date with 1970-01-01 (e.g. the next quarterly
                // date was listed but the AGM not yet announced). A stored date
                // that is still ahead is kept; only a past or invalid one is
                // cleared.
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

        // Unlike the m* price fields, cMeetingDay/cQuarterDay/cAskDates are
        // persisted columns. Writing them only into the store left cAskDates —
        // the "don't re-fetch this stock's dates for 7 days" throttle — alive
        // for the session only: after a reload it reverted to its stored value
        // (in the past), so every session re-fetched dates for every stock
        // whose meeting/quarter day had passed, and the freshly fetched dates
        // themselves were lost. Only the three date columns are written
        // (repositories.stocks.updateDates merges them into the row as stored),
        // never this whole in-memory copy: a full-record save could land after
        // a concurrent UpdateStock save or stock delete and revert the edit or
        // bring the deleted stock back. Failures are logged, not
        // surfaced: the dates are already correct in memory for this session,
        // and a write failure here must not break the price refresh.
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
        const totalPages = Math.ceil(portfolio.active.length / settings.stocksPerPage);
        runtime.clearStocksPages();
        for (let page = 1; page <= totalPages; page++) {
            if (options?.signal?.aborted) break;
            await loadOnlineData(page, options);
        }
    }

    return {loadOnlineData, refreshOnlineData, refreshAllOnlineData};
}
