/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Cache policy defaults used across layers.
 *
 * Note: there are multiple cache layers:
 * - fetch-service HTTP response caching (per URL/provider)
 * - UI per-stock quote freshness (so the holding sweep doesn't reload a quote too often)
 */
export const CACHE_POLICY = {
    /** Default TTL for generic HTTP cache entries (non-quote endpoints). */
    DEFAULT_HTTP_TTL_MS: 5 * 60 * 1000,
    /** Max age for stock quote HTTP cache entries (min/rate/max). */
    QUOTE_TTL_MS: 60_000,
    /**
     * How long a failed meeting/quarterly-date lookup (fetchDateData) is
     * remembered so it isn't retried on every page load. Deliberately longer
     * than QUOTE_TTL_MS: a lookup failure here is typically host-level (e.g.
     * bot protection answering the extension with a 403), not a
     * transient blip that clears within a minute, and every stock whose
     * meeting/quarter day has passed is retried on every `loadOnlineData`
     * call otherwise — one request per affected stock, indefinitely, with no
     * backoff at all.
     */
    DATE_LOOKUP_FAILURE_TTL_MS: 10 * 60 * 1000,
    /**
     * How old a remembered FX rate (`BROWSER_STORAGE.LAST_FX_RATES`) may be and
     * still stand in for a failed fetch. EUR/USD rarely moves more than a few
     * percent in a week, against the 10-20% error of converting with 1; an
     * older rate is not used, and the quote is shown unconverted as before.
     */
    FX_LAST_GOOD_MAX_AGE_MS: 7 * 24 * 60 * 60 * 1000,
    /** Max age for considering a stock's quote "fresh", so CompanyContent's holding sweep skips it. */
    ONLINE_RATES_MAX_AGE_MS: 60_000,
    /** Hard cap on the in-memory HTTP cache size; oldest entries are evicted once exceeded. */
    MAX_HTTP_CACHE_ENTRIES: 100
} as const;

