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
 * misbehaves, or before a release. Requests go out exactly as the extension
 * sends them, for public instruments only (SAP, DAX, gold, EUR/USD).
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

const quoteServices = Object.keys(FETCH.PROVIDERS).filter((name) => name !== "none");

describe("live quote providers", () => {
    it.each(quoteServices)("%s returns a plausible SAP quote", async (service) => {
        const getStorage = async (): Promise<StorageDataType> =>
            ({[BROWSER_STORAGE.SERVICE.key]: service}) as unknown as StorageDataType;

        const result = await fetchMinRateMaxData(
            [{id: 1, isin: SAP, min: "0", rate: "0", max: "0", cur: ""}],
            getStorage
        );

        expect(result.failedIsins).toEqual([]);
        expect(Number(result.data[0]?.rate)).toBeGreaterThan(1);
    });
});

describe("live market data", () => {
    it.each(["wstreet", "fnet"] as const)("%s returns the DAX level", async (provider) => {
        const indexes = await fetchIndexData({keys: ["dax"]}, provider);
        expect(indexes.find((i) => i.key === "dax")?.value).toBeGreaterThan(1000);
    });

    it.each(["wstreet", "fnet"] as const)("%s returns the gold price", async (provider) => {
        const materials = await fetchMaterialData({keys: ["au"]}, provider);
        expect(materials.find((m) => m.key === "Goldpreis")?.value).toBeGreaterThan(100);
    });

    it("fx-rate.net returns EUR/USD", async () => {
        const rates = await fetchExchangesData(["EURUSD"]);
        expect(rates[0]?.value).toBeGreaterThan(0.5);
        expect(rates[0]?.value).toBeLessThan(2);
    });
});

describe("live dates", () => {
    it.each(["onvista", "fnet"] as const)("%s answers a dates lookup for SAP", async (provider) => {
        const dates = await fetchDateData([{key: 1, value: SAP}], {}, provider);
        // A company may have no announced date yet, so only the answer itself
        // is checked: one entry, with numeric fields.
        expect(dates).toHaveLength(1);
        expect(typeof dates[0]?.value.gm).toBe("number");
    });
});
