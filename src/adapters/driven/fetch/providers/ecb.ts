/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {CACHE_POLICY, ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import type {ExchangeData} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {fetchWithCache} from "@/adapters/driven/fetch/httpClient";

/**
 * The European Central Bank's euro foreign exchange reference rates: one small
 * XML file, published on working days around 16:00 CET, with the rate of about
 * 30 currencies per 1 EUR. Unlike every other source in the app this is a
 * published data feed rather than a page to scrape, and its format has not
 * changed in many years.
 *
 * Used only as a fallback when fx-rate.net fails for a base pair (W8): its
 * rates are daily, not intraday.
 */
export const ECB_DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

/** The rates of one ECB publication. */
export interface EcbRates {
    /** Reference date, as UTC midnight (epoch ms). */
    date: number;
    /** Units of each currency per 1 EUR; always includes EUR itself as 1. */
    perEur: Record<string, number>;
}

const TIME = /<Cube\s+time=["'](\d{4})-(\d{2})-(\d{2})["']/;
const RATE = /<Cube\s+currency=["']([A-Z]{3})["']\s+rate=["'](\d+(?:\.\d+)?)["']/g;

/**
 * Reads the ECB daily XML.
 *
 * A regular expression rather than an XML parser: the file is tiny and
 * machine-written, the two patterns are its whole content, and this keeps the
 * parse independent of which DOMParser the context offers.
 *
 * @returns The rates, or `null` when the text is not a reference-rates file
 *          (no date or no rate).
 */
export function parseEcbRates(xml: string): EcbRates | null {
    const time = TIME.exec(xml);
    if (!time) return null;
    const date = Date.UTC(Number(time[1]), Number(time[2]) - 1, Number(time[3]));

    const perEur: Record<string, number> = {};
    for (const [, currency, rate] of xml.matchAll(RATE)) {
        const value = Number(rate);
        if (Number.isFinite(value) && value > 0) perEur[currency] = value;
    }
    if (Object.keys(perEur).length === 0) return null;
    perEur.EUR = 1;
    return {date, perEur};
}

/**
 * Derives currency pairs from the per-EUR rates.
 *
 * A pair "XXXYYY" means units of YYY per 1 XXX, as fx-rate.net delivers it,
 * so it is `perEur[YYY] / perEur[XXX]`. A pair with a currency the ECB does
 * not publish is left out.
 */
export function ecbPairRates(rates: EcbRates, pairs: readonly string[]): ExchangeData[] {
    const result: ExchangeData[] = [];
    for (const pair of pairs) {
        const from = rates.perEur[pair.substring(0, 3)];
        const to = rates.perEur[pair.substring(3, 6)];
        if (pair.length === 6 && from !== undefined && to !== undefined) {
            result.push({key: pair, value: to / from});
        }
    }
    return result;
}

/**
 * Fetches the ECB's latest reference rates for the given pairs.
 *
 * @param pairs - Pair codes such as "EURUSD".
 * @param options - `signal` cancels the request.
 * @returns The reference date and the pairs it could supply.
 * @throws {@link AppError} When the response is not a reference-rates file.
 */
export async function fetchEcbExchangeRates(
    pairs: readonly string[],
    options?: { signal?: AbortSignal }
): Promise<{ date: number; rates: ExchangeData[] }> {
    const xml = await fetchWithCache(ECB_DAILY_URL, CACHE_POLICY.DEFAULT_HTTP_TTL_MS, {signal: options?.signal});
    const parsed = parseEcbRates(xml);
    if (!parsed) {
        throw appError(ERROR_DEFINITIONS.SERVICES.FETCH.J.CODE, ERROR_CATEGORY.NETWORK, false, {url: ECB_DAILY_URL});
    }
    const rates = ecbPairRates(parsed, pairs);
    log("SERVICES fetch: ECB reference rates", {date: parsed.date, rates});
    return {date: parsed.date, rates};
}
