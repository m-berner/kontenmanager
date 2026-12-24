/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";
import {
    calculateMidQuote,
    DEFAULT_VALUE,
    detectCurrency,
    resolveQuoteCurrency
} from "@/adapters/driven/fetch/providerUtils";

describe("adapters/driven/fetch/providerUtils", () => {
    describe("calculateMidQuote", () => {
        it("averages a numeric bid/ask pair", () => {
            expect(calculateMidQuote("10", "20")).toBe("15");
        });

        it("handles localized decimal separators", () => {
            expect(calculateMidQuote("10,5", "11,5")).toBe("11");
        });

        it("ignores a non-numeric side (toNumber's 0 fallback counts as no quote) and returns the other side", () => {
            // Non-numeric input silently becomes 0 via toNumber()'s default fallback, and
            // calculateMidQuote deliberately excludes zero sides — so the "valid" side wins outright rather than the
            // pair averaging toward 0. This only surfaces the DEFAULT_VALUE fallback when both
            // sides are non-finite (e.g. NaN/Infinity survive toNumber unchanged).
            expect(calculateMidQuote("n/a", "20")).toBe("20");
            expect(calculateMidQuote("10", "n/a")).toBe("10");
        });

        it("falls back to DEFAULT_VALUE when both sides are non-finite", () => {
            expect(calculateMidQuote("Infinity", "-Infinity")).toBe(DEFAULT_VALUE);
        });

        // Zero side means "no quote on that side", not "the price is zero".
        // Averaging it in halved the real price: an illiquid stock rendered as
        // bid "0,00" / ask "100,00" produced 50, which fed mValue, mEuroChange
        // and the depot total.
        it("ignores a zero side and returns the other side's price unhalved", () => {
            expect(calculateMidQuote("0", "100")).toBe("100");
            expect(calculateMidQuote("100", "0")).toBe("100");
            expect(calculateMidQuote("0,00", "100,00")).toBe("100");
        });

        it("returns DEFAULT_VALUE when both sides are zero (no quote at all)", () => {
            // tgateFetcher treats DEFAULT_VALUE as "failed to parse rate" and
            // rejects, which is correct: there is no price to report.
            expect(calculateMidQuote("0", "0")).toBe(DEFAULT_VALUE);
        });

        it("still averages two real prices", () => {
            expect(calculateMidQuote("99", "101")).toBe("100");
        });

        it("reads a 4-decimal comma quote as German, forced or auto-detected", () => {
            // Auto-detection used to read "1,3105" as English thousands-grouping
            // (13105). English grouping has exactly 3 digits after a comma, so
            // a lone comma followed by 4 is a decimal either way.
            expect(calculateMidQuote("1,3105", "1,3170", "de")).toBe("1.31375");
            expect(calculateMidQuote("1,3105", "1,3170")).toBe("1.31375");
        });
    });

    describe("detectCurrency", () => {
        it("detects USD from the code or symbol", () => {
            expect(detectCurrency("123.45 USD")).toBe("USD");
            expect(detectCurrency("$123.45")).toBe("USD");
        });

        it("detects EUR from the code or symbol", () => {
            expect(detectCurrency("123,45 EUR")).toBe("EUR");
            expect(detectCurrency("123,45 €")).toBe("EUR");
        });

        it("returns an empty string (not a default) when no currency marker is found", () => {
            expect(detectCurrency("123.45")).toBe("");
        });

        // A bare `includes("$")` used to classify every dollar currency as
        // USD, so these quotes were converted with the USD rate.
        it("does not report non-US dollar currencies as USD", () => {
            expect(detectCurrency("CA$ 45,00")).toBe("CAD");
            expect(detectCurrency("A$ 12,00")).toBe("AUD");
            expect(detectCurrency("HK$ 80,00")).toBe("HKD");
            expect(detectCurrency("S$ 3,10")).toBe("SGD");
            expect(detectCurrency("NZ$ 5,00")).toBe("NZD");
        });

        // Unrecognized, they were taken as EUR by the providers.
        it.each([
            ["100,00 CHF", "CHF"],
            ["100,00CHF", "CHF"],
            ["Schweizer Franken", "CHF"],
            ["80,00 GBP", "GBP"],
            ["£80.00", "GBP"],
            ["Britisches Pfund", "GBP"]
        ])("reads %s as %s", (text, code) => {
            expect(detectCurrency(text)).toBe(code);
        });

        it("does not read a pence price as pounds", () => {
            expect(detectCurrency("8.000,00 GBp")).toBe("");
            expect(detectCurrency("8.000,00 GBX")).toBe("");
        });

        it("resolveQuoteCurrency marks the euro default as assumed, but not a stated currency", () => {
            for (const source of ["8.000,00 GBp", "8.000,00 GBX", "150,00 NOK", "12,50", ""]) {
                expect(resolveQuoteCurrency(source)).toEqual({currency: "EUR", isCurrencyAssumed: true});
            }
            expect(resolveQuoteCurrency("12,50 €")).toEqual({currency: "EUR"});
            expect(resolveQuoteCurrency("12,50 USD")).toEqual({currency: "USD"});
        });

        it("still reads US$ as USD although it contains S$", () => {
            expect(detectCurrency("US$ 10,00")).toBe("USD");
        });

        it("recognizes spelled-out non-US dollar names", () => {
            // Taken over from the removed parseCurrency: a "Kanadischer
            // Dollar" listing used to be reported as USD and converted with
            // the USD rate.
            expect(detectCurrency("Kanadischer Dollar")).toBe("CAD");
            expect(detectCurrency("Australischer Dollar")).toBe("AUD");
            expect(detectCurrency("Hongkong-Dollar")).toBe("HKD");
            expect(detectCurrency("Singapur-Dollar")).toBe("SGD");
        });
    });
});