/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {BROWSER_STORAGE, CACHE_POLICY, ERROR_CATEGORY, FETCH} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS, serializeError} from "@/domain/errors";
import type {
    CompanyData,
    DateData,
    ExchangeData,
    NumberStringPair,
    OnlineStorageData,
    ServiceName,
    StockMarketData,
    StorageDataType,
    StringNumberPair
} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {clearCache, getCache, getCacheStats, setCache} from "@/adapters/driven/fetch/httpCache";
import {
    fetchTextNoCache,
    fetchTextWithCacheFollowRedirect,
    fetchWithCache,
    fetchWithRetry,
    parseHTML
} from "@/adapters/driven/fetch/httpClient";
import {ardFetcher, sanitizeArdDetailUrlFromOnclick} from "@/adapters/driven/fetch/providers/ard";
import {fetchEcbExchangeRates} from "@/adapters/driven/fetch/providers/ecb";
import {goyaxFetcher} from "@/adapters/driven/fetch/providers/goyax";
import {tgateFetcher} from "@/adapters/driven/fetch/providers/tgate";
import {wstreetFetcher} from "@/adapters/driven/fetch/providers/wstreet";
import {fetchIndexDataWstreet} from "@/adapters/driven/fetch/providers/wstreetIndexes";
import {fetchMaterialDataWstreet} from "@/adapters/driven/fetch/providers/wstreetMaterials";

/**
 * Target of the connectivity probe (`fetchIsOk`). Any host the manifest grants
 * works, since any answer proves connectivity; wallstreet-online is the default
 * quote provider, so the request goes nowhere a normal session does not.
 */
const CONNECTIVITY_PROBE_URL = "https://www.wallstreet-online.de";
/**
 * onvista.de stock pages, addressed by bare ISIN: `/aktien/<ISIN>` redirects
 * to the canonical `/aktien/<Name>-Aktie-<ISIN>` page, and an unknown ISIN
 * to the `/aktien/finder` search page.
 */
const ONVISTA = {
    STOCK: "https://www.onvista.de/aktien/",
    /** Next.js route of a resolved stock page (`__NEXT_DATA__.page`). */
    STOCK_PAGE_ROUTE: "/aktien/[...snapshot]"
};
const FX = {
    NAME: "fx-rate",
    QUOTE: "https://fx-rate.net/calculator/?c_input="
};

/**
 * Budget for the whole connectivity probe. Deliberately far below
 * `fetchWithRetry`'s 30 s: this answers a decorative status icon that renders as
 * "no connection" while it waits, so a slow answer is worse than a wrong one.
 */
const CONNECTIVITY_PROBE_TIMEOUT_MS = 5_000;

export type FetchAdapter = ReturnType<typeof createFetchAdapter>;

export {clearCache, fetchWithRetry, getCache, getCacheStats, setCache};
export {fetchTextWithCacheFollowRedirect, fetchWithCache, parseHTML};
export {sanitizeArdDetailUrlFromOnclick};

export function createFetchAdapter() {
    return {
        fetchWithRetry,
        fetchWithCache,
        parseHTML,
        fetchCompanyData,
        fetchMinRateMaxData,
        fetchDateData,
        fetchExchangesData,
        fetchEcbExchangeRates,
        fetchIndexData,
        fetchMaterialData,
        fetchIsOk,
        clearCache,
        getCacheStats
    };
}

/**
 * Fetches company metadata (name and symbol) from ISIN.
 *
 * @param isin - International Securities Identification Number (12 characters)
 * @returns Company name and trading symbol
 * @throws {@link AppError} When ISIN is invalid or company not found
 */
export async function fetchCompanyData(isin: string): Promise<CompanyData> {
    if (!isin || isin.length !== 12) {
        throw appError(
            ERROR_DEFINITIONS.SERVICES.FETCH.C.CODE,
            ERROR_CATEGORY.VALIDATION,
            false
        );
    }
    const service = FETCH.PROVIDERS["tgate"];
    if (!service) {
        // Gracefully degrade in environments without a configured service.
        return {company: "", symbol: ""};
    }

    {
        const html = await fetchTextWithCacheFollowRedirect(service.QUOTE + isin);
        const doc = await parseHTML(html);

        const col1 = doc.querySelector("#col1_content");
        const companyRaw =
            col1?.querySelector("h1")?.textContent ??
            col1?.querySelector("h2")?.textContent ??
            col1?.textContent ??
            "";
        const company = companyRaw.split(/[,\n\r]/)[0]?.trim() || "";

        // Prefer label-based extraction for resilience against layout changes.
        // Real tradegate.de markup is a header-row+data-row table (WKN/Kürzel/
        // ISIN/Handelswährung), not label:value row pairs - match the header
        // cell's text to find which data column holds the symbol ("Kürzel").
        let symbol = "";
        // Scope to col1_content's first table specifically (the WKN/Kürzel/
        // ISIN table) - col1_content also contains several unrelated
        // Bid/Ask market-data tables further down. So a plain "table tr"
        // scan across the whole container would silently mix rows from
        // different tables together.
        const col1Rows = col1?.querySelector("table")?.querySelectorAll<HTMLTableRowElement>("tr") ?? [];
        const headerRow = col1Rows[0];
        if (headerRow) {
            const headerCells = Array.from(headerRow.cells);
            const symbolColumnIndex = headerCells.findIndex((cell) => {
                const label = cell.textContent?.trim().toLowerCase() ?? "";
                return label.includes("kürzel") || label.includes("symbol");
            });
            if (symbolColumnIndex !== -1) {
                symbol = col1Rows[1]?.cells[symbolColumnIndex]?.textContent?.trim() || "";
            }
        }
        // Fallback for older/unrecognized markup: fixed row/column within the
        // same scoped table (never falls back to a document-global table).
        if (!symbol && col1Rows.length > 1) {
            symbol = col1Rows[1]?.cells[1]?.textContent?.trim() || "";
        }

        // A page that loaded but simply carries no company/symbol still returns
        // blanks — that is a legitimate "not found", not a failure.
        //
        // Fetch and parse failures are NOT caught here anymore. Swallowing
        // every error made a network failure, a 404 and "this page has no
        // symbol" indistinguishable to the caller, which left StockForm.vue's
        // dedicated ISIN-lookup error branch permanently unreachable: a lookup
        // that failed for an infrastructure reason silently looked like "no
        // data found". StockForm already clears the fields and alerts the user
        // on a rejection, which is the intended behavior.
        return {company: company || "", symbol: symbol || ""};
    }
}

/**
 * Reads the next general-meeting and result-report dates out of an onvista.de
 * stock page.
 *
 * The page is a Next.js render that embeds its data as JSON in
 * `<script id="__NEXT_DATA__">`; `props.pageProps.data.calendarEvents` lists
 * the stock's UPCOMING events, each with an `eventCategoryType`
 * (`GENERAL_MEETING`, `RESULT_REPORTS`, `DIVIDENDS`, ...) and an ISO
 * `datetimeStart` ("2027-05-05T00:00:00.000+00:00").
 *
 * `GENERAL_MEETING` also covers investor/analyst conferences, so a meeting is
 * only taken when its company-event subcategory says "Hauptversammlung" (when
 * onvista supplies one). `RESULT_REPORTS` covers quarterly, half-year and
 * annual reports alike — all of them are the "next figures" date.
 *
 * Exported for unit tests only.
 *
 * @returns `{gm, qf}` as UTC-midnight timestamps, 0 where there is no such
 * event; `null` when this is not a stock page we can read (unknown ISIN
 * redirected to the finder, a redesign, a bot-challenge page) — a failed
 * lookup, never "no dates".
 */
export function parseOnvistaDates(
    html: string,
    now: number = Date.now()
): { gm: number; qf: number } | null {
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) return null;

    let nextData: unknown;
    try {
        nextData = JSON.parse(match[1]);
    } catch {
        return null;
    }

    type OnvistaEvent = {
        eventCategoryType?: unknown;
        datetimeStart?: unknown;
        stocksCompanyEvent?: { companyEvent?: { nameSubcategory?: unknown } };
    };
    const root = nextData as {
        page?: unknown;
        props?: { pageProps?: { data?: { calendarEvents?: unknown } } };
    } | null;
    if (root?.page !== ONVISTA.STOCK_PAGE_ROUTE) return null;
    const events = root.props?.pageProps?.data?.calendarEvents;
    if (!Array.isArray(events)) return null;

    // Midnight UTC today: an event dated today still counts as upcoming.
    const today = new Date(now);
    const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());

    const toUtcDay = (value: unknown): number => {
        if (typeof value !== "string") return 0;
        const parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
        if (!parts) return 0;
        return Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
    };

    // Earliest upcoming date per kind, rather than trusting list order.
    const earliest = (accept: (_event: OnvistaEvent) => boolean): number =>
        (events as OnvistaEvent[])
            .filter((event) => event !== null && typeof event === "object" && accept(event))
            .map((event) => toUtcDay(event.datetimeStart))
            .filter((time) => time >= todayUtc)
            .reduce((min, time) => (min === 0 || time < min ? time : min), 0);

    const gm = earliest((event) => {
        if (event.eventCategoryType !== "GENERAL_MEETING") return false;
        const sub = event.stocksCompanyEvent?.companyEvent?.nameSubcategory;
        return typeof sub !== "string" || /hauptversammlung/i.test(sub);
    });
    const qf = earliest((event) => event.eventCategoryType === "RESULT_REPORTS");

    return {gm, qf};
}

/**
 * Fetches upcoming company event dates (general meetings, quarterly reports).
 *
 * @param obj - Array of company identifiers (`key`) and ISINs (`value`)
 * Read from onvista.de's stock pages (see `parseOnvistaDates`). finanzen.net,
 * the original source, was removed in 2026-12: its bot protection answered the
 * extension with a flat 403.
 *
 * @param obj - Array of company identifiers (`key`) and ISINs (`value`)
 * @param options
 * @returns Array of date data with timestamps for GM and quarterly reports
 */
export async function fetchDateData(
    obj: NumberStringPair[],
    options?: { signal?: AbortSignal }
): Promise<DateData[]> {
    if (obj.length === 0) return [];

    // A per-entry `null` means "the lookup FAILED", which callers must treat
    // differently from a successful lookup that simply found no dates
    // ({gm: 0, qf: 0}). Previously every failure was swallowed here and still
    // returned a well-formed {gm: 0, qf: 0}, so useOnlineStockData could not
    // tell the two apart: it overwrote the stock's stored cMeetingDay/
    // cQuarterDay with DATE.ISO ("1970-01-01"), persisted that, and pushed
    // cAskDates 7 days out — destroying correct stored dates on a transient
    // network blip and then refusing to retry for a week. Failed entries are
    // dropped from the result so `dateResponse.find(...)` misses them and the
    // consumer leaves the stock untouched.
    const settled = await Promise.all(
        obj.map(async (entry: NumberStringPair): Promise<DateData | null> => {
            const searchUrl = `${ONVISTA.STOCK}${encodeURIComponent(entry.value)}`;
            // Prefixed, like `resultCacheKey` below, to keep this bare-flag
            // cache entry out of the shared HTTP-text cache's key namespace.
            // Remembers a failed lookup for CACHE_POLICY.DATE_LOOKUP_FAILURE_TTL_MS
            // so a host-level failure (e.g. bot protection answering the
            // extension with a 403) does not cost a fresh network
            // request for every affected stock on every page load/reload —
            // there was previously no backoff at all, only the (correct, but
            // separate) refusal to overwrite stored dates with a failure.
            const failureCacheKey = `datefail:${searchUrl}`;
            if (getCache(failureCacheKey, CACHE_POLICY.DATE_LOOKUP_FAILURE_TTL_MS)) {
                return null;
            }

            try {
                // Only the two extracted dates are cached, not the
                // ~700 KB page (see `fetchTextNoCache`).
                const resultCacheKey = `dates:${searchUrl}`;
                const cachedResult = getCache(resultCacheKey, CACHE_POLICY.DEFAULT_HTTP_TTL_MS);
                let found: { gm: number; qf: number } | null;
                if (cachedResult !== null) {
                    found = JSON.parse(cachedResult) as { gm: number; qf: number };
                } else {
                    const {text} = await fetchTextNoCache(searchUrl, {signal: options?.signal});
                    found = parseOnvistaDates(text);
                    if (found) setCache(resultCacheKey, JSON.stringify(found));
                }
                if (!found) {
                    log(
                        "SERVICES fetch: unexpected onvista page (unknown ISIN or layout change)",
                        {entry},
                        "warn"
                    );
                    setCache(failureCacheKey, "1", CACHE_POLICY.DATE_LOOKUP_FAILURE_TTL_MS);
                    return null;
                }
                return {key: entry.key, value: found};
            } catch (error) {
                // A cancellation is NOT a failed lookup, and must not arm the
                // backoff below. The fetch rethrows immediately on
                // caller abort, and aborts here are routine rather than
                // exceptional: `CompanyContent`'s `startOnlineLoad()` aborts
                // the previous controller on every `onCurrentItems` emission —
                // a page change, a re-sort, any change to the rendered row set
                // — and on the FX-divisor watcher. Caching those would let one
                // ordinary pagination click suppress meeting/quarter-date
                // lookups for every in-flight stock for the next ten minutes,
                // which is the opposite of what the backoff is for.
                //
                // `fetchMinRateMaxData` already special-cases the same class
                // (see its `signal.aborted` check); this path was the one that
                // missed it, and it also persisted the mistake.
                //
                // Still returns null — "no result", so the caller leaves the
                // stock's stored dates untouched — just without the marker.
                //
                // The caller's own signal is the whole test, and it is exact
                // rather than approximate. The network call on this path goes
                // through `fetchTextNoCache`, which shares `fetchWithRetry`'s
                // core (`fetchAndRead`); that rethrows a raw AbortError in
                // one case only: `controller.signal.aborted && reason !==
                // timeoutReason`, i.e. caller cancellation. Its own 30 s
                // timeout aborts the INTERNAL controller with an AppError
                // reason and is deliberately excluded there. So a timeout still
                // arrives here as an ordinary failure and still arms the
                // backoff — which is right, a timeout being a real failure.
                // Sniffing `error.name` as well would add a branch that cannot
                // be reached independently of this one.
                if (options?.signal?.aborted) {
                    log(
                        "SERVICES fetch: date data fetch aborted",
                        {entry},
                        "info"
                    );
                    return null;
                }
                log(
                    "SERVICES fetch: Failed to fetch date data",
                    {entry, error},
                    "warn"
                );
                setCache(failureCacheKey, "1", CACHE_POLICY.DATE_LOOKUP_FAILURE_TTL_MS);
                // Not {gm: 0, qf: 0}: the caller would read that as "this
                // stock genuinely has no dates" and wipe whatever it already
                // had stored.
                return null;
            }
        })
    );

    return settled.filter((entry): entry is DateData => entry !== null);
}

/**
 * Fetches current exchange rates for currency pairs.
 *
 * @param exchangeCodes - Array of 6-character currency pair codes (e.g., 'USDEUR')
 * @param options
 * @returns Array of exchange rates, filtering out failed requests
 */
export async function fetchExchangesData(
    exchangeCodes: string[],
    options?: { signal?: AbortSignal }
): Promise<ExchangeData[]> {
    if (exchangeCodes.length === 0) return [];

    const results = await Promise.allSettled(
        exchangeCodes.map(async (code): Promise<ExchangeData> => {
            const url = `${FX.QUOTE}${code.substring(
                0,
                3
            )}&cp_input=${code.substring(3, 6)}&amount_from=1`;
            const html = await fetchWithCache(url, CACHE_POLICY.DEFAULT_HTTP_TTL_MS, {signal: options?.signal});
            const doc = await parseHTML(html);

            const rateElement = doc.querySelector("[data-rate]");
            if (!rateElement) {
                throw appError(
                    ERROR_DEFINITIONS.SERVICES.FETCH.J.CODE,
                    ERROR_CATEGORY.NETWORK,
                    false
                );
            }

            const rateString = rateElement.getAttribute("data-rate");
            // fx-rate.net renders very small rates in scientific notation
            // (e.g. "3.80749993431E-5" for low-value currencies like VND/IDR/
            // IRR) - the exponent suffix must be captured, or a naive
            // decimal-only match silently truncates to the mantissa and
            // Number.parseFloat returns a value ~10^5 too large.
            const rateMatch = rateString?.match(/[-+]?[0-9]*\.?[0-9]+(?:[eE][-+]?[0-9]+)?/g);
            if (!rateMatch) {
                throw appError(
                    ERROR_DEFINITIONS.SERVICES.FETCH.J.CODE,
                    ERROR_CATEGORY.NETWORK,
                    false,
                    {code, rateString}
                );
            }
            const rate = Number.parseFloat(rateMatch[0]);

            return {key: code, value: rate};
        })
    );

    const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === "rejected"
    );
    if (rejected.length > 0) {
        log(
            "SERVICES fetch: fetchExchangesData partial failures",
            {
                total: exchangeCodes.length,
                rejected: rejected.length,
                errors: rejected.slice(0, 3).map((r) => serializeError(r.reason))
            },
            "warn"
        );
    }

    return results
        .filter(
            (r): r is PromiseFulfilledResult<ExchangeData> =>
                r.status === "fulfilled"
        )
        .map((r) => r.value);
}

/**
 * Fetches current values for major stock market indices, from
 * wallstreet-online.de (one page per index; see `fetchIndexDataWstreet` for
 * its caveats). finanzen.net, the original source, was removed in 2026-12.
 *
 * @param options - `keys` limits the request to the selected indexes.
 * @returns Array of index names and current values
 */
export async function fetchIndexData(
    options?: { signal?: AbortSignal; keys?: readonly string[] }
): Promise<StringNumberPair[]> {
    return fetchIndexDataWstreet(options);
}

/**
 * Tests internet connectivity by attempting to reach a known endpoint.
 *
 * **Any HTTP response means we are online — including a rejection.** This used
 * to go through `fetchWithRetry` and return `response.ok`, which conflated two
 * different facts: "there is no internet" and "that one server refused us".
 * The probe's first target, finanzen.net, sat behind Akamai bot protection and
 * answered an extension's fetch (no site cookies, a `moz-extension://` origin)
 * with a flat `403 Forbidden` on every path. `fetchWithRetry` treats 403 as
 * final, threw, and TitleBar showed the "disconnected" icon permanently to a
 * user whose connection was fine. A 403 is
 * proof of connectivity: the packets reached Akamai and came back. Only a
 * request that never completes at all — DNS failure, no route, timeout — says
 * anything about the network.
 *
 * `fetchWithRetry` is bypassed for the same reason: its retry ladder exists to
 * turn a flaky request into a good response, and this probe does not need a good
 * response. Retrying a 403 three times over 3 s only delays the answer.
 *
 * @returns True if the endpoint answered at all, false if the request could not
 *          complete
 */
export async function fetchIsOk(options?: { signal?: AbortSignal }): Promise<boolean> {
    // Free, request-free negative. `false` is authoritative (the OS reports no
    // network); `true` means nothing on its own, so it only short-circuits the
    // failure case.
    if (!navigator.onLine) {
        return false;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CONNECTIVITY_PROBE_TIMEOUT_MS);
    const callerSignal = options?.signal;
    const onCallerAbort = () => controller.abort();
    if (callerSignal?.aborted) {
        controller.abort();
    } else {
        callerSignal?.addEventListener("abort", onCallerAbort, {once: true});
    }

    try {
        // `HEAD`, because the body is never read: a `GET` downloaded a whole
        // homepage on every app start and discarded it. A server that refuses
        // HEAD answers 405, which still proves the point.
        await fetch(CONNECTIVITY_PROBE_URL, {method: "HEAD", signal: controller.signal});
        return true;
    } catch (err) {
        // This is a non-critical connectivity probe; callers only need a boolean.
        void err;
        return false;
    } finally {
        clearTimeout(timeoutId);
        callerSignal?.removeEventListener("abort", onCallerAbort);
    }
}

/**
 * Fetches current commodity and material prices, from wallstreet-online.de
 * (one page per material; see `fetchMaterialDataWstreet` for its caveats,
 * notably two commodities it cannot supply a USD price for). finanzen.net, the
 * original source, was removed in 2026-12.
 *
 * @param options - `keys` limits the request to the selected materials.
 * @returns Array of material names and prices
 */
export async function fetchMaterialData(
    options?: { signal?: AbortSignal; keys?: readonly string[] }
): Promise<StringNumberPair[]> {
    return fetchMaterialDataWstreet(options);
}

/**
 * Fetches current stock market data (rate, min, max) for multiple securities.
 *
 * @param storageOnline - Array of online storage items containing ISINs
 * @param getStorage - Function to retrieve browser storage data
 * @param options
 * @returns Array of stock market data with normalized values
 * @throws {@link AppError} When service is invalid or fetcher not found
 */
export async function fetchMinRateMaxData(
    storageOnline: OnlineStorageData[],
    getStorage: (_keys?: string[] | null) => Promise<StorageDataType>,
    options?: { signal?: AbortSignal }
): Promise<{ data: (StockMarketData | null)[]; failedIsins: string[] }> {
    if (storageOnline.length === 0) {
        return {data: [], failedIsins: []};
    }

    log("SERVICES fetch: Fetching min/rate/max data", {
        count: storageOnline.length
    });

    const storageService = await getStorage([BROWSER_STORAGE.SERVICE.key]);
    const serviceName = storageService[BROWSER_STORAGE.SERVICE.key] as ServiceName;

    // Test/E2E mode: when service is disabled, do not perform any network calls
    if (serviceName === "none") {
        log("SERVICES fetch: service=none; skipping min/rate/max fetch");
        return {data: [], failedIsins: []};
    }
    const service = FETCH.PROVIDERS[serviceName];

    if (!service) {
        throw appError(
            ERROR_DEFINITIONS.SERVICES.FETCH.G.CODE,
            ERROR_CATEGORY.VALIDATION,
            false
        );
    }

    const fetcher = serviceFetchers[serviceName];
    if (!fetcher) {
        throw appError(
            ERROR_DEFINITIONS.SERVICES.FETCH.H.CODE,
            ERROR_CATEGORY.NETWORK,
            false
        );
    }

    const urls = storageOnline.map((item) => ({
        value: service.QUOTE + item.isin,
        key: item.id ?? -1
    }));

    // No non-null assertion on `arr[0]`: a fetcher that resolved an empty array
    // would put `undefined` into `data` despite the declared
    // `(StockMarketData | null)[]`. Consumers only guard with `if (data)`, so it
    // happened to work — but the assertion was a type lie of exactly the shape
    // that hides real defects. Normalize a missing entry to `null` instead.
    const settled = await Promise.allSettled(
        urls.map((urlObj) => fetcher([urlObj], options).then((arr) => arr[0] ?? null))
    );

    // If the caller's signal was aborted, propagate as AbortError so callers
    // handle it cleanly — avoids spurious "failed to receive data" alerts for
    // fetches that were canceled by navigation, not by a real network error.
    if (options?.signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
    }

    const failedIsins = settled
        .map((r, i) => r.status === "rejected" ? storageOnline[i].isin : null)
        .filter((v): v is string => v !== null);

    const data = settled.map((r) =>
        r.status === "fulfilled" ? r.value : null
    );

    return {data, failedIsins};
}

const serviceFetchers: Partial<Record<ServiceName, typeof ardFetcher>> = {
    ard: ardFetcher,
    goyax: goyaxFetcher,
    tgate: tgateFetcher,
    wstreet: wstreetFetcher
};