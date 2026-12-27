/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Fetches the info-bar values (exchange rates, indexes, materials) that are selected in the settings
 * but have no value in the runtime store yet.
 *
 * The app tab fills these maps once, after the start (`appAdapter.fetchExternalData`), for what is
 * selected then. The selection is edited on the options page, a separate extension context with its
 * own Pinia: the app tab receives the new `settings.*` arrays through `storage.onChanged` and fetches
 * the missing values here.
 *
 * Extracted from AppIndex so it can be tested (a `<script setup>` block is not importable).
 */

import {SETTINGS} from "@/domain/constants";
import type {ExchangeData, StringNumberPair} from "@/domain/types";
import {log} from "@/domain/utils/utils";

export type MarketDataTopUpDeps = {
    settings: {
        service: string;
        exchanges: readonly string[];
        indexes: readonly string[];
        materials: readonly string[];
    };
    runtime: {
        infoExchanges: Map<string, number>;
        infoIndexes: Map<string, number>;
        infoMaterials: Map<string, number>;
    };
    fetchAdapter: {
        fetchExchangesData: (_codes: string[], _options?: { signal?: AbortSignal }) => Promise<ExchangeData[]>;
        fetchIndexData: (_options?: { signal?: AbortSignal; keys?: readonly string[] }) => Promise<StringNumberPair[]>;
        fetchMaterialData: (_options?: { signal?: AbortSignal; keys?: readonly string[] }) => Promise<StringNumberPair[]>;
    };
};

/** Materials are stored by label in `infoMaterials` (see InfoBar), selected by key. */
function materialLabel(key: string): string | undefined {
    return (SETTINGS.MATERIALS as Record<string, string>)[key];
}

/**
 * @returns The number of values written.
 */
export async function fetchMissingMarketData(
    deps: MarketDataTopUpDeps,
    signal?: AbortSignal
): Promise<number> {
    const {settings, runtime, fetchAdapter} = deps;

    // "Deactivated" means no requests, as in `appAdapter.fetchExternalData`.
    if (settings.service === "none") return 0;

    const exchanges = settings.exchanges.filter((code) => !runtime.infoExchanges.has(code));
    const indexes = settings.indexes.filter(
        (key) => key in SETTINGS.INDEXES && !runtime.infoIndexes.has(key)
    );
    const materials = settings.materials.filter((key) => {
        const label = materialLabel(key);
        return label !== undefined && !runtime.infoMaterials.has(label);
    });

    if (exchanges.length + indexes.length + materials.length === 0) return 0;

    const [exchangeData, indexData, materialData] = await Promise.allSettled([
        exchanges.length > 0 ? fetchAdapter.fetchExchangesData(exchanges, {signal}) : Promise.resolve([]),
        indexes.length > 0 ? fetchAdapter.fetchIndexData({signal, keys: indexes}) : Promise.resolve([]),
        materials.length > 0 ? fetchAdapter.fetchMaterialData({signal, keys: materials}) : Promise.resolve([])
    ]);
    if (signal?.aborted) return 0;

    let written = 0;
    const write = (
        result: PromiseSettledResult<Array<{ key: string; value: number }>>,
        target: Map<string, number>,
        wanted: Set<string>,
        kind: string
    ): void => {
        if (result.status === "rejected") {
            log("COMPOSABLES marketDataTopUp: fetch failed", {kind, reason: result.reason}, "warn");
            return;
        }
        for (const {key, value} of result.value) {
            // Only what was missing: a source that answers with more than was
            // asked must not overwrite values the boot fetch already holds.
            if (wanted.has(key) && Number.isFinite(value)) {
                target.set(key, value);
                written++;
            }
        }
    };

    write(exchangeData, runtime.infoExchanges, new Set(exchanges), "exchanges");
    write(indexData, runtime.infoIndexes, new Set(indexes), "indexes");
    write(
        materialData,
        runtime.infoMaterials,
        new Set(materials.map((key) => materialLabel(key) as string)),
        "materials"
    );
    return written;
}
