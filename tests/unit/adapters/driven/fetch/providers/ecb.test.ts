/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {
    ECB_DAILY_URL,
    ecbPairRates,
    fetchEcbExchangeRates,
    parseEcbRates
} from "@/adapters/driven/fetch/providers/ecb";
import {clearCache} from "@/adapters/driven/fetch/httpCache";

// Trimmed from the live file of 2026-12-20 (published 2026-12-18), tabs and
// single quotes as served.
const ECB_XML = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
\t<gesmes:subject>Reference rates</gesmes:subject>
\t<gesmes:Sender>
\t\t<gesmes:name>European Central Bank</gesmes:name>
\t</gesmes:Sender>
\t<Cube>
\t\t<Cube time='2026-12-18'>
\t\t\t<Cube currency='USD' rate='1.0704'/>
\t\t\t<Cube currency='JPY' rate='172.87'/>
\t\t\t<Cube currency='GBP' rate='0.83648'/>
\t\t\t<Cube currency='CHF' rate='0.9293'/>
\t\t</Cube>
\t</Cube>
</gesmes:Envelope>`;

describe("ECB reference rates", () => {
    describe("parseEcbRates", () => {
        it("reads the reference date as UTC midnight and every rate per EUR, plus EUR itself", () => {
            expect(parseEcbRates(ECB_XML)).toEqual({
                date: Date.UTC(2026, 11, 18),
                perEur: {USD: 1.0704, JPY: 172.87, GBP: 0.83648, CHF: 0.9293, EUR: 1}
            });
        });

        it("accepts double quotes too", () => {
            const xml = ECB_XML.replaceAll("'", "\"");
            expect(parseEcbRates(xml)?.perEur.USD).toBe(1.0704);
        });

        it.each([
            ["an HTML error page", "<html><body>Bitte warten…</body></html>"],
            ["a file without a date", ECB_XML.replace("time='2026-12-18'", "")],
            ["a file without rates", ECB_XML.replace(/<Cube currency[^>]*\/>/g, "")]
        ])("returns null for %s", (_label, xml) => {
            expect(parseEcbRates(xml)).toBeNull();
        });
    });

    describe("ecbPairRates", () => {
        const rates = {date: 0, perEur: {EUR: 1, USD: 1.0704, CHF: 0.9293}};

        it("derives EUR pairs directly and others through EUR", () => {
            const result = ecbPairRates(rates, ["EURUSD", "USDEUR", "USDCHF"]);

            expect(result.map((entry) => entry.key)).toEqual(["EURUSD", "USDEUR", "USDCHF"]);
            expect(result[0].value).toBe(1.0704);
            expect(result[1].value).toBeCloseTo(1 / 1.0704, 10);
            expect(result[2].value).toBeCloseTo(0.9293 / 1.0704, 10);
        });

        it("leaves out a pair with a currency the ECB does not publish", () => {
            expect(ecbPairRates(rates, ["EURXYZ", "EURUSD"])).toEqual([{key: "EURUSD", value: 1.0704}]);
        });
    });

    describe("fetchEcbExchangeRates", () => {
        beforeEach(() => {
            clearCache();
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        it("fetches the daily file once and returns the requested pairs with its date", async () => {
            const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(ECB_XML, {status: 200}));

            const result = await fetchEcbExchangeRates(["EURUSD"]);

            expect(String(fetchMock.mock.calls[0][0])).toBe(ECB_DAILY_URL);
            expect(result).toEqual({date: Date.UTC(2026, 11, 18), rates: [{key: "EURUSD", value: 1.0704}]});
        });

        it("throws when the response is not a reference-rates file", async () => {
            vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("<html></html>", {status: 200}));

            await expect(fetchEcbExchangeRates(["EURUSD"])).rejects.toThrow();
        });
    });
});
