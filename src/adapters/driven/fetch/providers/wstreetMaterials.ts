/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {CACHE_POLICY, FETCH, SETTINGS} from "@/domain/constants";
import type {StringNumberPair} from "@/domain/types";
import {log, toNumber} from "@/domain/utils/utils";

import {fetchWithCache, parseHTML} from "@/adapters/driven/fetch/httpClient";

/**
 * Maps this app's material keys (`SETTINGS.MATERIALS`) to wallstreet-online.de's per-commodity page
 * slugs under `/rohstoffe/`.
 *
 * Every key in `SETTINGS.MATERIALS` has an entry here. Tin is not offered by the app, because the site
 * has no page for it.
 */
const WSTREET_MATERIAL_SLUGS: Readonly<Record<string, string>> = {
    au: "goldpreis",
    ag: "silberpreis",
    brent: "oelpreis-brent",
    wti: "oelpreis-wti",
    cu: "kupferpreis",
    pt: "platinpreis",
    al: "aluminiumpreis",
    ni: "nickelpreis",
    pb: "bleipreis",
    pd: "palladiumpreis"
};

/**
 * Reads the current price from a fetched wallstreet-online.de commodity page.
 *
 * Every page carries a `.quoteValue span` (the number) and a sibling `.quote_currency` (its unit)
 * inside `#quoteBoxMarker`. Returns `null` for anything this shouldn't report, rather than a phantom
 * 0.
 *
 * **The USD check is load-bearing.** InfoBar labels every material figure as a USD price, but some of
 * the site's commodity pages (aluminum and lead) carry a "PKT" unit instead: index points, not a price
 * per tonne. Showing nothing is better than a wrong but plausible value.
 */
function parseWstreetMaterialPage(doc: Document): number | null {
    // Scoped to #quoteBoxMarker, the wrapper around the page's own quote box, NOT a document-global
    // `.quote_currency` lookup: the "Kursleiste" ticker ribbon above it renders its own
    // `.quote_currency` spans for the percent change, so an unscoped lookup finds "%" on every page
    // and every material would be rejected.
    const quoteBox = doc.querySelector("#quoteBoxMarker");
    if (!quoteBox) return null;

    const currency = quoteBox.querySelector(".quote_currency")?.textContent?.trim().toUpperCase() ?? "";
    if (currency !== "USD") return null;

    const raw = quoteBox.querySelector(".quoteValue span")?.textContent?.trim() ?? "";
    if (!raw) return null;

    const value = toNumber(raw, {locale: "de"});
    return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Fetches current commodity prices from wallstreet-online.de.
 *
 * One request per configured material — `Promise.allSettled` so one bad/blocked page (or one
 * quoted in "PKT" rather than USD, see `parseWstreetMaterialPage`) does not
 * take the rest down with it.
 *
 * @returns Array of material names (matching `SETTINGS.MATERIALS`' German
 *          labels, the keys of InfoBar's `infoMaterials` map) and their USD
 *          prices.
 */
export async function fetchMaterialDataWstreet(
    options?: { signal?: AbortSignal; keys?: readonly string[] }
): Promise<StringNumberPair[]> {
    log("SERVICES fetch: Fetching material data (wstreet)");

    const home = FETCH.PROVIDERS["wstreet"]?.HOME ?? "";
    if (!home) return [];

    const entries = Object.entries(SETTINGS.MATERIALS)
        .map(([key, label]) => ({key, label, slug: WSTREET_MATERIAL_SLUGS[key]}))
        .filter((entry): entry is { key: string; label: string; slug: string } => Boolean(entry.slug))
        // One page per material, so only the selected ones (by settings key,
        // e.g. "au"; results stay keyed by label).
        .filter((entry) => options?.keys === undefined || options.keys.includes(entry.key));

    const settled = await Promise.allSettled(
        entries.map(async (entry): Promise<StringNumberPair> => {
            const url = `${home}/rohstoffe/${entry.slug}`;
            const html = await fetchWithCache(url, CACHE_POLICY.DEFAULT_HTTP_TTL_MS, {signal: options?.signal});
            const doc = await parseHTML(html);
            const value = parseWstreetMaterialPage(doc);

            if (value === null) {
                throw new Error(`wstreet materials: no usable USD price for "${entry.key}" (${url})`);
            }

            return {key: entry.label, value};
        })
    );

    const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    if (rejected.length > 0) {
        log(
            "SERVICES fetch: fetchMaterialDataWstreet partial failures",
            {
                total: entries.length,
                rejected: rejected.length,
                errors: rejected.slice(0, 3).map((r) => String(r.reason))
            },
            "warn"
        );
    }

    return settled
        .filter((r): r is PromiseFulfilledResult<StringNumberPair> => r.status === "fulfilled")
        .map((r) => r.value);
}
