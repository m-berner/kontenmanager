/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {goyaxFetcher} from "@/adapters/driven/fetch/providers/goyax";
import {clearCache} from "@/adapters/driven/fetch/httpCache";

function mockHtmlResponse(html: string): void {
    vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            url: "https://example.com/quote",
            text: vi.fn().mockResolvedValue(html)
        })
    );
}

describe("goyaxFetcher", () => {
    beforeEach(() => {
        clearCache();
    });

    it("parses rate and 52-week min/max from labeled list entries", async () => {
        mockHtmlResponse(`
            <div id="instrument-ueberblick">
                <div>
                    <ul>
                        <li>52 Wochen Hoch 20,00</li>
                        <li>52 Wochen Tief 10,00</li>
                    </ul>
                </div>
                <div>
                    <ul><li>Kurs 12,50</li></ul>
                </div>
            </div>
        `);

        const result = await goyaxFetcher([{key: 1, value: "https://example.com/quote"}]);

        expect(result).toEqual([
            {id: 1, isin: "", rate: "12.50", min: "10.00", max: "20.00", cur: "EUR", isCurrencyAssumed: true}
        ]);
    });

    it.each([
        {badge: "EUR", expected: {cur: "EUR", isCurrencyAssumed: undefined}},
        {badge: "USD", expected: {cur: "USD", isCurrencyAssumed: undefined}},
        {badge: "GBp", expected: {cur: "EUR", isCurrencyAssumed: true}}
    ])("reads the currency $badge off the page header when the price row has none", async ({badge, expected}) => {
        mockHtmlResponse(`
            <p class="instrument-details">
                <span aria-label="Währung" class="badge">Währung: <span>${badge}</span></span>
            </p>
            <div id="instrument-ueberblick">
                <div></div>
                <div><ul><li><span>Kurs (23.12.2026)</span><span>189,70</span></li></ul></div>
            </div>
        `);

        const [quote] = await goyaxFetcher([{key: 1, value: "https://example.com/quote"}]);

        expect(quote).toMatchObject({rate: "189.70", ...expected});
    });

    // `\b52\b` also matched a VALUE token: a day-range row after the real
    // 52-week rows overwrote them with the day high/low.
    it("does not take a day-range row containing the number 52 as the 52-week range", async () => {
        mockHtmlResponse(`
            <div id="instrument-ueberblick">
                <div>
                    <ul>
                        <li>52 Wochen Hoch 60,00</li>
                        <li>52 Wochen Tief 40,00</li>
                        <li>Tageshoch 52,40</li>
                        <li>Tagestief 52,10</li>
                    </ul>
                </div>
                <div>
                    <ul><li>Kurs 52,30</li></ul>
                </div>
            </div>
        `);

        const result = await goyaxFetcher([{key: 9, value: "https://example.com/quote"}]);

        expect(result[0]).toMatchObject({min: "40.00", max: "60.00"});
    });

    // `\bjahr\b` matched only a standalone "Jahr", not the compound labels.
    it("takes Jahreshoch/Jahrestief rows as the yearly range", async () => {
        mockHtmlResponse(`
            <div id="instrument-ueberblick">
                <div>
                    <ul>
                        <li>Jahreshoch 120,50</li>
                        <li>Jahrestief 80,10</li>
                        <li>Tageshoch 101,00</li>
                    </ul>
                </div>
                <div>
                    <ul><li>Kurs 100,00</li></ul>
                </div>
            </div>
        `);

        const result = await goyaxFetcher([{key: 3, value: "https://example.com/quote"}]);

        expect(result[0]).toMatchObject({min: "80.10", max: "120.50"});
    });

    it("falls back to fixed list/table structure on older markup", async () => {
        mockHtmlResponse(`
            <div id="instrument-ueberblick">
                <div>
                    <table></table>
                    <table>
                        <tr><td>r0</td></tr>
                        <tr><td>r1</td></tr>
                        <tr><td>r2</td></tr>
                        <tr><td>r3</td></tr>
                        <tr><td>a</td><td>b</td><td>c</td><td>77,00</td></tr>
                        <tr><td>a</td><td>b</td><td>c</td><td>22,00</td></tr>
                    </table>
                </div>
                <div>
                    <ul class="list-rows"><li>skip</li></ul>
                    <ul class="list-rows">
                        <li>a</li><li>b</li><li>c</li><li>Label) 33,30</li>
                    </ul>
                </div>
            </div>
        `);

        const result = await goyaxFetcher([{key: 2, value: "https://example.com/quote"}]);

        expect(result).toEqual([
            {id: 2, isin: "", rate: "33.30", min: "22.00", max: "77.00", cur: "EUR", isCurrencyAssumed: true}
        ]);
    });

    it("extracts only the first number in the fixed-structure fallback", async () => {
        mockHtmlResponse(`
            <div id="instrument-ueberblick">
                <div><table></table><table></table></div>
                <div>
                    <ul class="list-rows"><li>skip</li></ul>
                    <ul class="list-rows">
                        <li>a</li><li>b</li><li>c</li><li>Geld/Brief) 33,30 / 33,40</li>
                    </ul>
                </div>
            </div>
        `);

        const result = await goyaxFetcher([{key: 4, value: "https://example.com/quote"}]);

        // Used to return the whole "33,30 / 33,40", which the consumer parsed as 3330.
        expect(result[0].rate).toBe("33.30");
    });

    it("rejects when the overview container is missing", async () => {
        mockHtmlResponse("<div></div>");

        await expect(
            goyaxFetcher([{key: 3, value: "https://example.com/quote"}])
        ).rejects.toThrow();
    });
});