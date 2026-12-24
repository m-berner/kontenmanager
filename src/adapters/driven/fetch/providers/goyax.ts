/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {CACHE_POLICY} from "@/domain/constants";
import type {FetchResult, NumberStringPair, StockMarketData} from "@/domain/types";
import {log, normalizeNumber} from "@/domain/utils/utils";

import {fetchTextWithCacheFollowRedirect, parseHTML} from "@/adapters/driven/fetch/httpClient";
import {DEFAULT_VALUE, detectCurrency, resolveQuoteCurrency} from "@/adapters/driven/fetch/providerUtils";

export async function goyaxFetcher(
    urls: NumberStringPair[],
    options?: { signal?: AbortSignal }
): Promise<StockMarketData[]> {
    return Promise.all(
        urls.map(async (urlObj: NumberStringPair): Promise<StockMarketData> => {
            const html = await fetchTextWithCacheFollowRedirect(
                urlObj.value,
                CACHE_POLICY.QUOTE_TTL_MS,
                {signal: options?.signal}
            );
            const doc = await parseHTML(html);
            const {rate, min, max, currency, isCurrencyAssumed} = extractGoyaxStockData(doc);

            if (rate === DEFAULT_VALUE) {
                throw new Error(`goyax: failed to parse rate for ${urlObj.value}`);
            }

            return {
                id: urlObj.key,
                isin: "",
                rate: normalizeNumber(rate, "de"),
                min: normalizeNumber(min, "de"),
                max: normalizeNumber(max, "de"),
                // The currency extractGoyaxRate detected, not a hardcoded EUR: a
                // truthy `cur` decides the FX divisor in useOnlineStockData, so a
                // wrong one leaves a USD quote unconverted. `withCurrency` falls
                // back to EUR when the page names no known currency.
                cur: currency,
                isCurrencyAssumed
            };
        })
    );
}

function extractGoyaxMinMax(doc: Document): { min: string; max: string } {
    const OVERVIEW_SELECTOR = "div#instrument-ueberblick > div";

    try {
        const extractLastNumber = (value: string): string => {
            const matches = Array.from(value.matchAll(/[-+]?\d[\d.,]*/g)).map((m) => m[0]).filter(Boolean);
            const last = matches.length > 0 ? matches[matches.length - 1] : null;
            return last?.trim() ?? DEFAULT_VALUE;
        };

        const nodes = doc.querySelectorAll(OVERVIEW_SELECTOR);

        if (nodes.length === 0) {
            log("SERVICES fetch", {
                parser: "extractGoyaxMinMax",
                reason: "missing overview nodes",
                selector: OVERVIEW_SELECTOR
            }, "warn");
            return {min: DEFAULT_VALUE, max: DEFAULT_VALUE};
        }

        const context = nodes[0] ?? doc;

        // Preferred: label-based scan for 52-week/year high/low values.
        let min = DEFAULT_VALUE;
        let max = DEFAULT_VALUE;
        const rows = context.querySelectorAll("tr, li");
        for (const row of rows) {
            const text = (row.textContent ?? "").replace(/\s+/g, " ").trim();
            if (!text) continue;
            const lower = text.toLowerCase();

            // "52" only as the start of a "52 Wochen"/"52W"/"52-Wochen" label. A bare `\b52\b` also
            // matches a VALUE such as "Tageshoch 52,30" (the comma is a word boundary), which would
            // store a day high as the 52-week range.
            //
            // "jahr" with no trailing boundary, so the compound labels "Jahreshoch"/"Jahrestief" count
            // as well.
            const isYearish = /\b52[\s-]*w|\bjahr|\b1\s*j\b/i.test(text);
            if (!isYearish) continue;

            if (lower.includes("hoch")) {
                const candidate = extractLastNumber(text);
                if (candidate !== DEFAULT_VALUE) max = candidate;
            } else if (lower.includes("tief")) {
                const candidate = extractLastNumber(text);
                if (candidate !== DEFAULT_VALUE) min = candidate;
            }
        }

        // Require BOTH sides before accepting this tier. With only one, the fallbacks below could
        // still find the other, which would otherwise stay "0" and be shown as a real 52-week low/high
        // of 0,00 €.
        if (min !== DEFAULT_VALUE && max !== DEFAULT_VALUE) {
            return {min, max};
        }

        // Preferred, tier 2: the 52-week range is the "1 Jahr" column of a
        // "Statistiken" comparison table, with the period header ("1 Jahr")
        // and the row label ("Hoch"/"Tief") in different cells. Match by label
        // text on both axes (not a fixed row/column index) so this stays
        // resilient if goyax adds or reorders a row or a column.
        for (const table of Array.from(context.querySelectorAll("table"))) {
            const headerCells = Array.from(table.querySelectorAll("thead th"));
            const yearColIdx = headerCells.findIndex((th) => /1\s*jahr/i.test(th.textContent ?? ""));
            if (yearColIdx < 1) continue;
            const cellIdx = yearColIdx - 1; // header includes a leading blank <th> for the row-label column; body <td>s don't.

            for (const row of table.querySelectorAll("tbody tr")) {
                const rowLabel = (row.querySelector("th")?.textContent ?? "").toLowerCase();
                if (!rowLabel.includes("hoch") && !rowLabel.includes("tief")) continue;
                const cell = row.querySelectorAll("td")[cellIdx];
                const cellText = cell?.textContent?.trim();
                if (!cellText) continue;
                // extractLastNumber, NOT the raw cell text, as in tier 1 above: these cells carry a
                // leading percentage change before the price ("+12,5 % 123,45"), and toNumber takes
                // the FIRST number, so the percentage would become the 52-week high.
                const candidate = extractLastNumber(cellText);
                if (candidate === DEFAULT_VALUE) continue;
                if (rowLabel.includes("hoch")) max = candidate;
                else min = candidate;
            }

            // Same both-sides requirement as tier 1 above.
            if (min !== DEFAULT_VALUE && max !== DEFAULT_VALUE) {
                return {min, max};
            }
        }

        // Fallback: old fixed structure (kept as a last resort).
        const tables = context.querySelectorAll("table");
        if (tables.length < 2) {
            log("SERVICES fetch", {
                parser: "extractGoyaxMinMax",
                reason: "missing tables",
                tables: tables.length
            }, "warn");
            return {min: DEFAULT_VALUE, max: DEFAULT_VALUE};
        }
        const tableRows = tables[1].querySelectorAll("tr");
        if (tableRows.length < 6) {
            log("SERVICES fetch", {
                parser: "extractGoyaxMinMax",
                reason: "missing rows",
                rows: tableRows.length
            }, "warn");
            return {min: DEFAULT_VALUE, max: DEFAULT_VALUE};
        }
        const maxCells = tableRows[4].querySelectorAll("td");
        const minCells = tableRows[5].querySelectorAll("td");

        // Same protections as tiers 1 and 2: `extractLastNumber`, because of the leading percentage
        // change, and only sides still missing are filled in, so a side found above is never
        // overwritten with DEFAULT_VALUE. Both sides are required, because one real side next to a "0"
        // would be shown as a real-looking 52-week low or high of 0,00 €.
        if (max === DEFAULT_VALUE) {
            max = extractLastNumber(maxCells[3]?.textContent?.trim() ?? "");
        }
        if (min === DEFAULT_VALUE) {
            min = extractLastNumber(minCells[3]?.textContent?.trim() ?? "");
        }

        return {min, max};
    } catch (error) {
        log("SERVICES fetch", {parser: "extractGoyaxMinMax", reason: "exception", error}, "warn");
        return {min: DEFAULT_VALUE, max: DEFAULT_VALUE};
    }
}

/**
 * Extracts the current rate and the currency it is quoted in, detected from
 * the same text the rate came from. Falls back to EUR when no marker is
 * present (the common German-market case). The currency matters: a truthy
 * `cur` decides useOnlineStockData's FX divisor.
 */
function extractGoyaxRate(doc: Document): Pick<FetchResult, "rate" | "currency" | "isCurrencyAssumed"> {
    const OVERVIEW_SELECTOR = "div#instrument-ueberblick > div";
    // The price rows usually carry no currency; the badge in the page header names it.
    const HEADER_CURRENCY_SELECTOR = ".instrument-details [aria-label='Währung']";
    const withCurrency = (rate: string, source: string) => ({
        rate,
        ...resolveQuoteCurrency(
            detectCurrency(source) || (doc.querySelector(HEADER_CURRENCY_SELECTOR)?.textContent ?? "")
        )
    });

    try {
        const extractFirstNumber = (value: string): string => {
            const match = value.match(/[-+]?\d[\d.,]*/);
            return match?.[0]?.trim() ?? DEFAULT_VALUE;
        };

        const nodes = doc.querySelectorAll(OVERVIEW_SELECTOR);

        if (nodes.length < 2) {
            log("SERVICES fetch", {
                parser: "extractGoyaxRate",
                reason: "missing overview nodes",
                selector: OVERVIEW_SELECTOR,
                nodes: nodes.length
            }, "warn");
            return withCurrency(DEFAULT_VALUE, "");
        }

        const context = nodes[1] ?? doc;

        // Prefer labeled list/table entries.
        const candidates = context.querySelectorAll("li, tr");
        for (const candidate of candidates) {
            const text = (candidate.textContent ?? "").replace(/\s+/g, " ").trim();
            if (!text) continue;

            if (/\b(kurs|letzter|aktuell|preis)\b/i.test(text)) {
                // Keep old behavior if the format contains parentheses, but fall back to number extraction.
                const afterParen = text.includes(")") ? text.split(")").slice(1).join(")").trim() : "";
                const raw = afterParen || text;
                const rate = extractFirstNumber(raw);
                // Read the currency off the whole row, not just the slice the
                // number came from: the marker often sits beside the label.
                if (rate !== DEFAULT_VALUE) return withCurrency(rate, text);
            }
        }

        // Fallback: old fixed structure (kept as a last resort).
        const listRows = context.querySelectorAll("ul.list-rows");
        const listItems = listRows.length >= 2 ? listRows[1].querySelectorAll("li") : [];
        const rateText = listItems.length >= 4 ? (listItems[3].textContent ?? "") : "";
        const parts = rateText ? rateText.split(")") : [];
        if (parts.length > 1) {
            // extractFirstNumber, like every other branch: the raw text after
            // ")" would carry both prices ("33,30 / 33,40"), and an empty
            // remainder would pass as a price of 0.
            return withCurrency(extractFirstNumber(parts[1] ?? ""), rateText);
        }
        return withCurrency(extractFirstNumber(rateText), rateText);
    } catch (error) {
        log("SERVICES fetch", {parser: "extractGoyaxRate", reason: "exception", error}, "warn");
        return withCurrency(DEFAULT_VALUE, "");
    }
}

function extractGoyaxStockData(doc: Document): FetchResult {
    const {rate, currency, isCurrencyAssumed} = extractGoyaxRate(doc);
    const {min, max} = extractGoyaxMinMax(doc);

    return {
        rate,
        min,
        max,
        currency,
        isCurrencyAssumed
    };
}
