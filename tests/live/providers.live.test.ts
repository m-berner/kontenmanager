/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Live check of every scraper against the real websites (`npm run test:live`).
 *
 * Each case asks one source for well-known public data and asserts that the
 * parser still finds a plausible value. A failure here means a site changed
 * its markup, blocks the extension, or is down — run it after a provider
 * misbehaves, or before a release. Requests go out through real Firefox (see
 * setup.ts), for public instruments only (SAP, DAX, gold, EUR/USD).
 *
 * Do not run it repeatedly in a row: one run sends about 20 requests, and on
 * 2026-12-20 six runs within minutes made wallstreet-online's bot protection
 * (Myra) challenge the whole connection — the installed extension included,
 * since it shares the IP address — for a while afterwards.
 */

import {describe, expect, it} from "vitest";
import {BROWSER_STORAGE, FETCH} from "@/domain/constants";
import type {StorageDataType} from "@/domain/types";
import {
    fetchDateData,
    fetchExchangesData,
    fetchIndexData,
    fetchMaterialData,
    fetchMinRateMaxData
} from "@/adapters/driven/fetchAdapter";

const SAP = "DE0007164600";

/**
 * Sources that are known not to answer the extension, and why. Their cases
 * still run, so the suite notices when one works again, but they do not fail
 * the run: a red suite should mean "something new broke".
 */
const KNOWN_BLOCKED: Record<string, string> = {
    // Akamai answers with a ~2 KB interstitial whose script sets a cookie; the
    // extension runs no page script, so it never gets the real page. Market
    // data sometimes gets through, quotes and dates practically never.
    fnet: "finanzen.net: Akamai bot-protection interstitial",
    // m.aktiencheck.de no longer resolves (NXDOMAIN since 2026-12). The new
    // aktiencheck.de renders its search results with JavaScript, so a
    // script-less fetch cannot read quotes from it either.
    acheck: "Aktien-Check: m.aktiencheck.de is gone, aktiencheck.de needs JavaScript"
};

/**
 * Runs `check` strictly for a working source. For a known-blocked one, a
 * failure is expected and only noted; a success is reported loudly, because
 * the entry in KNOWN_BLOCKED (and possibly the provider's status in the app)
 * is then out of date.
 */
async function checkSource(source: string, check: () => Promise<void>): Promise<void> {
    const reason = KNOWN_BLOCKED[source];
    if (!reason) {
        await check();
        return;
    }
    try {
        await check();
    } catch {
        // eslint-disable-next-line no-console -- the report is this suite's output
        console.info(`[live] ${source}: still blocked (${reason})`);
        return;
    }
    // eslint-disable-next-line no-console -- the report is this suite's output
    console.warn(`[live] ${source} WORKS AGAIN: remove it from KNOWN_BLOCKED (${reason})`);
}

const quoteServices = Object.keys(FETCH.PROVIDERS).filter((name) => name !== "none");

describe("live quote providers", () => {
    it.each(quoteServices)("%s returns a plausible SAP quote", async (service) => {
        const getStorage = async (): Promise<StorageDataType> =>
            ({[BROWSER_STORAGE.SERVICE.key]: service}) as unknown as StorageDataType;

        await checkSource(service, async () => {
            const result = await fetchMinRateMaxData(
                [{id: 1, isin: SAP, min: "0", rate: "0", max: "0", cur: ""}],
                getStorage
            );
            expect(result.failedIsins).toEqual([]);
            expect(Number(result.data[0]?.rate)).toBeGreaterThan(1);
        });
    });
});

describe("live market data", () => {
    it.each(["wstreet", "fnet"] as const)("%s returns the DAX level", async (provider) => {
        await checkSource(provider, async () => {
            const indexes = await fetchIndexData({keys: ["dax"]}, provider);
            expect(indexes.find((i) => i.key === "dax")?.value).toBeGreaterThan(1000);
        });
    });

    it.each(["wstreet", "fnet"] as const)("%s returns the gold price", async (provider) => {
        await checkSource(provider, async () => {
            const materials = await fetchMaterialData({keys: ["au"]}, provider);
            expect(materials.find((m) => m.key === "Goldpreis")?.value).toBeGreaterThan(100);
        });
    });

    it("fx-rate.net returns EUR/USD", async () => {
        const rates = await fetchExchangesData(["EURUSD"]);
        expect(rates[0]?.value).toBeGreaterThan(0.5);
        expect(rates[0]?.value).toBeLessThan(2);
    });
});

describe("live dates", () => {
    it.each(["onvista", "fnet"] as const)("%s answers a dates lookup for SAP", async (provider) => {
        await checkSource(provider, async () => {
            const dates = await fetchDateData([{key: 1, value: SAP}], {}, provider);
            // A company may have no announced date yet, so only the answer
            // itself is checked: one entry, with numeric fields.
            expect(dates).toHaveLength(1);
            expect(typeof dates[0]?.value.gm).toBe("number");
        });
    });
});
