/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {SETTINGS} from "@/domain/constants";
import {fetchMissingMarketData, type MarketDataTopUpDeps} from "@/adapters/ui/composables/marketDataTopUp";

function makeDeps(overrides: {
    service?: string;
    exchanges?: string[];
    indexes?: string[];
    materials?: string[];
    infoExchanges?: Map<string, number>;
    infoIndexes?: Map<string, number>;
    infoMaterials?: Map<string, number>;
} = {}) {
    const fetchAdapter = {
        fetchExchangesData: vi.fn(async (codes: string[]) => codes.map((key) => ({key, value: 1.5}))),
        fetchIndexData: vi.fn(async (options?: { keys?: readonly string[] }) =>
            (options?.keys ?? Object.keys(SETTINGS.INDEXES)).map((key) => ({key, value: 100}))),
        fetchMaterialData: vi.fn(async (options?: { keys?: readonly string[] }) =>
            (options?.keys ?? Object.keys(SETTINGS.MATERIALS)).map((key) => ({
                key: SETTINGS.MATERIALS[key as keyof typeof SETTINGS.MATERIALS],
                value: 200
            })))
    };
    const deps: MarketDataTopUpDeps = {
        settings: {
            service: overrides.service ?? "wstreet",
            exchanges: overrides.exchanges ?? [],
            indexes: overrides.indexes ?? [],
            materials: overrides.materials ?? []
        },
        runtime: {
            infoExchanges: overrides.infoExchanges ?? new Map(),
            infoIndexes: overrides.infoIndexes ?? new Map(),
            infoMaterials: overrides.infoMaterials ?? new Map()
        },
        fetchAdapter
    };
    return {deps, fetchAdapter};
}

describe("fetchMissingMarketData", () => {
    it("fetches nothing while the provider is deactivated", async () => {
        const {deps, fetchAdapter} = makeDeps({
            service: "none", exchanges: ["EURCHF"], indexes: ["dax"], materials: ["au"]
        });

        expect(await fetchMissingMarketData(deps)).toBe(0);

        for (const fetch of Object.values(fetchAdapter)) expect(fetch).not.toHaveBeenCalled();
    });

    // A pair added on the options page reached the app tab's settings through
    // storage.onChanged, but its rate was never fetched until a reload.
    it("fetches the rate of a selected pair that has none yet, and only that one", async () => {
        const {deps, fetchAdapter} = makeDeps({
            exchanges: ["EURUSD", "EURCHF"],
            infoExchanges: new Map([["EURUSD", 1.1]])
        });

        const written = await fetchMissingMarketData(deps);

        expect(fetchAdapter.fetchExchangesData).toHaveBeenCalledWith(["EURCHF"], expect.anything());
        expect(deps.runtime.infoExchanges.get("EURCHF")).toBe(1.5);
        expect(deps.runtime.infoExchanges.get("EURUSD")).toBe(1.1);
        expect(written).toBe(1);
    });

    it("fetches newly selected indexes and materials by key, storing materials under their label", async () => {
        const {deps, fetchAdapter} = makeDeps({
            indexes: ["dax", "dow"],
            materials: ["au", "ag"],
            infoIndexes: new Map([["dax", 1]]),
            infoMaterials: new Map([[SETTINGS.MATERIALS.au, 2]])
        });

        await fetchMissingMarketData(deps);

        expect(fetchAdapter.fetchIndexData).toHaveBeenCalledWith(expect.objectContaining({keys: ["dow"]}));
        expect(fetchAdapter.fetchMaterialData).toHaveBeenCalledWith(expect.objectContaining({keys: ["ag"]}));
        expect(deps.runtime.infoIndexes.get("dow")).toBe(100);
        expect(deps.runtime.infoIndexes.get("dax")).toBe(1);
        expect(deps.runtime.infoMaterials.get(SETTINGS.MATERIALS.ag)).toBe(200);
        expect(deps.runtime.infoMaterials.get(SETTINGS.MATERIALS.au)).toBe(2);
    });

    // A source that answers with more than `keys` asked for must not
    // overwrite values the boot fetch already holds.
    it("does not overwrite values it did not ask for", async () => {
        const {deps, fetchAdapter} = makeDeps({
            indexes: ["dax", "dow"],
            infoIndexes: new Map([["dax", 1]])
        });
        fetchAdapter.fetchIndexData.mockResolvedValue([{key: "dax", value: 999}, {key: "dow", value: 5}]);

        await fetchMissingMarketData(deps);

        expect(deps.runtime.infoIndexes.get("dax")).toBe(1);
        expect(deps.runtime.infoIndexes.get("dow")).toBe(5);
    });

    it("makes no request when everything selected already has a value", async () => {
        const {deps, fetchAdapter} = makeDeps({
            exchanges: ["EURUSD"],
            infoExchanges: new Map([["EURUSD", 1.1]])
        });

        expect(await fetchMissingMarketData(deps)).toBe(0);
        expect(fetchAdapter.fetchExchangesData).not.toHaveBeenCalled();
        expect(fetchAdapter.fetchIndexData).not.toHaveBeenCalled();
        expect(fetchAdapter.fetchMaterialData).not.toHaveBeenCalled();
    });

    it("keeps the other kinds when one fetch fails", async () => {
        const {deps, fetchAdapter} = makeDeps({exchanges: ["EURCHF"], indexes: ["dow"]});
        fetchAdapter.fetchIndexData.mockRejectedValue(new Error("offline"));

        await fetchMissingMarketData(deps);

        expect(deps.runtime.infoExchanges.get("EURCHF")).toBe(1.5);
        expect(deps.runtime.infoIndexes.has("dow")).toBe(false);
    });

    it("writes nothing once aborted", async () => {
        const {deps} = makeDeps({exchanges: ["EURCHF"]});
        const controller = new AbortController();
        controller.abort();

        expect(await fetchMissingMarketData(deps, controller.signal)).toBe(0);
        expect(deps.runtime.infoExchanges.size).toBe(0);
    });
});
