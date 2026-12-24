/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import type {FetchResult} from "@/domain/types";
import {log, toNumber} from "@/domain/utils/utils";

/**
 * The currency a provider reports when its page carries no currency marker.
 *
 * A provider must use this, never `""`, for "no marker found at all": an empty
 * `cur` lets useOnlineStockData infer USD from a "US" ISIN prefix and divide an
 * EUR-quoted price by the USD rate, a plausible-looking wrong price in mValue,
 * mChange and the depot total (see ard.ts's `currencyOf` for the same
 * reasoning). `detectCurrency` itself returns `""` so callers can tell "found
 * EUR" from "not known"; the caller substitutes this.
 */
export const DEFAULT_CURRENCY = "EUR";
export const DEFAULT_CURRENCY_SYMBOL = "€";
export const DEFAULT_VALUE = "0";

/**
 * Parses a bid/ask side into a finite number, or null if it couldn't be
 * parsed (as opposed to a genuine, parseable zero price).
 *
 * @param raw
 * @param locale - Forces the decimal/group-separator convention. Omitted, the
 *   side falls through to `toNumber`'s own auto-detection
 *   (`detectNumberFormat`), which is a guess for a lone "1,234" or "1.234". A
 *   caller whose source always renders one convention — Tradegate is always
 *   comma-decimal — should pass it explicitly rather than rely on the guess.
 */
function parseQuoteSide(raw: string, locale?: "de" | "en"): number | null {
    if (raw.trim() === "") return null;
    try {
        const parsed = toNumber(raw, {throwOnError: true, locale});
        return Number.isFinite(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * Computes the mid-quote from bid and ask strings.
 *
 * A side that is zero or fails to parse means "no quote on that side", not
 * "the price is zero": averaging it in would halve the price. When only one
 * side has a price, that side is the best available price.
 *
 * Returns DEFAULT_VALUE when neither side yields a usable price, which callers
 * such as tgateFetcher already treat as "failed to parse rate" and reject.
 *
 * @param bid - Bid price string.
 * @param ask - Ask price string.
 * @param locale - Forwarded to `parseQuoteSide` for both sides; see its doc
 *   comment. Omitted, auto-detection is used.
 * @returns Mid-quote as a string, or DEFAULT_VALUE on error.
 */
export function calculateMidQuote(bid: string, ask: string, locale?: "de" | "en"): string {
    const bidNumber = parseQuoteSide(bid, locale);
    const askNumber = parseQuoteSide(ask, locale);

    const usableBid = bidNumber !== null && bidNumber !== 0 ? bidNumber : null;
    const usableAsk = askNumber !== null && askNumber !== 0 ? askNumber : null;

    if (usableBid !== null && usableAsk !== null) {
        return ((usableBid + usableAsk) / 2).toString();
    }
    if (usableBid !== null) return usableBid.toString();
    if (usableAsk !== null) return usableAsk.toString();

    log("SERVICES fetch", {
        parser: "calculateMidQuote",
        reason: "no usable bid/ask (both unparseable or zero)",
        bid,
        ask
    }, "warn");
    return DEFAULT_VALUE;
}

/**
 * Detects currency from raw cell/element text.
 * Returns "" when unknown — intentionally avoids falling back to DEFAULT_CURRENCY
 * so callers can distinguish "found EUR" from "not yet known".
 *
 * @param value - Raw text to inspect.
 * @returns ISO currency code or "".
 */
export function detectCurrency(value: string): string {
    // The order is load-bearing: explicit US markers first ("US$" contains "S$", so testing SGD first
    // would read every US quote as Singapore dollars), then the non-US dollar currencies, and only
    // then a bare "$", which means USD once every prefixed symbol is consumed. A wrong marker converts
    // with the wrong rate, which is worse than no conversion.
    if (/\bUSD\b/.test(value) || value.includes("US$")) return "USD";
    for (const {code, pattern} of DOLLAR_CURRENCIES) {
        if (pattern.test(value)) return code;
    }
    if (value.includes("$")) return "USD";
    if (value.includes("EUR") || value.includes("€")) return "EUR";
    if (/(?<![A-Z])CHF(?![A-Z])|Schweizer Franken|Swiss Franc/.test(value)) return "CHF";
    // Case-sensitive: "GBp" is pence, and read as pounds the price would be 100 times too high.
    if (/(?<![A-Z])GBP(?![A-Z])|£|Britische[sr]? Pfund|Pfund Sterling|Pound Sterling/.test(value)) return "GBP";
    return "";
}

/**
 * The currency of a quote, for a provider that reads it off the page.
 *
 * Falls back to DEFAULT_CURRENCY when `source` names none the app knows (pence, "NOK", or nothing
 * at all), and says so in `isCurrencyAssumed`, so the user can be told that the price may be wrong.
 *
 * @param source - Raw text that carries the currency marker.
 */
export function resolveQuoteCurrency(source: string): Pick<FetchResult, "currency" | "isCurrencyAssumed"> {
    const currency = detectCurrency(source);
    return currency ? {currency} : {currency: DEFAULT_CURRENCY, isCurrencyAssumed: true};
}

/**
 * Non-USD currencies whose name/symbol also contains the word "Dollar" or a
 * bare "$". Checked after the explicit US markers but before the bare-"$"
 * fallback, most specific first, so "CA$" or "Kanadischer Dollar" is not
 * read as USD and converted with the USD rate.
 *
 * Returning the true ISO code lets useOnlineStockData's divisor chain use that
 * currency's own rate, or keep the previous prices when there is none, but never
 * convert wrongly. A truthy `cur` also suppresses the ISIN-prefix USD inference for
 * a non-US-domiciled stock.
 *
 * Order within the list matters too: "CA$" contains "A$", so CAD must be tested
 * before AUD.
 */
const DOLLAR_CURRENCIES: ReadonlyArray<{ code: string; pattern: RegExp }> = [
    {code: "CAD", pattern: /\bCAD\b|CA\$|KANADISCHER?[- ]DOLLAR|CANADIAN[- ]DOLLAR/i},
    {code: "AUD", pattern: /\bAUD\b|A\$|AUSTRALISCHER?[- ]DOLLAR|AUSTRALIAN[- ]DOLLAR/i},
    {code: "NZD", pattern: /\bNZD\b|NZ\$|NEUSEELAND[- ]?DOLLAR|NEW[- ]ZEALAND[- ]DOLLAR/i},
    {code: "HKD", pattern: /\bHKD\b|HK\$|HONGKONG[- ]?DOLLAR|HONG[- ]KONG[- ]DOLLAR/i},
    {code: "SGD", pattern: /\bSGD\b|S\$|SINGAPUR[- ]?DOLLAR|SINGAPORE[- ]DOLLAR/i}
] as const;
