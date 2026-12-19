/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Which stocks `CompanyContent`'s holding sweep fetches, page by page.
 *
 * Extracted from the SFC purely so it can be tested (a `<script setup>` block is
 * not importable): every quote-sweep bug of the 2026-12-19 audit rounds —
 * starting at the remembered page instead of 1, and page-number freshness
 * skipping off-screen rows after a sort — lived in this decision. See
 * `tests/unit/adapters/ui/composables/holdingSweep.test.ts`.
 *
 * Not a `use*` composable: it holds no reactive state and calls no Vue API.
 * It lives here rather than in `views/` because that folder is for `.vue`
 * screens; this is the plain-module neighbor its single consumer imports.
 */

import {PORTFOLIO} from "@/domain/constants";
import type {StockItem} from "@/domain/types";

/** One `loadOnlineData` call of the sweep: a positional page and the stocks to fetch on it. */
export interface HoldingSweepRequest {
    page: number;
    stockIds: number[];
}

/**
 * Plans the sweep over every page from `startPage` to the last one.
 *
 * Pages are positional slices of `items` (`portfolio.active`, always in its
 * default order), so a page here is the table's page only while the table is
 * unsorted — enough for the sweep's purpose, which is that every holding gets
 * a quote for the depot total.
 *
 * - A page without any holding >= `PORTFOLIO.MINIMUM_THRESHOLD` is skipped, not
 *   treated as a stop signal: `cFirstPage`-pinned stocks with no holdings sort
 *   ahead of unpinned ones that have them, so an empty page can sit between two
 *   that need quotes. The WHOLE page is checked, not its first item, because a
 *   page can straddle that pinned/unpinned boundary.
 * - Fresh stocks are left out, and a page whose stocks are all fresh is
 *   skipped (`loadOnlineData` never skips a fresh stock itself, so a sweep
 *   from page 1 would otherwise re-fetch quotes loaded less than a minute
 *   ago). Freshness is per stock, not per page number: the visible-row
 *   refresh loads the table's SORTED page, whose number this default-order page
 *   shares but not its stocks — a page-number marker set by it skipped this
 *   page's off-screen rows, which then kept quotes converted with the old
 *   divisors.
 *
 * @param items - `portfolio.active`, in its default order
 * @param perPage - `settings.stocksPerPage`
 * @param startPage - First page to examine (1-based)
 * @param isFresh - Whether a stock's quote is still fresh
 */
export function planHoldingSweep(
    items: readonly StockItem[],
    perPage: number,
    startPage: number,
    isFresh: (stockId: number) => boolean
): HoldingSweepRequest[] {
    const requests: HoldingSweepRequest[] = [];
    if (perPage <= 0) return requests;
    const totalPages = Math.ceil(items.length / perPage);

    for (let page = Math.max(1, startPage); page <= totalPages; page++) {
        const first = perPage * (page - 1);
        const pageItems = items.slice(first, first + perPage);

        if (!pageItems.some((stock) => (stock.mPortfolio ?? 0) >= PORTFOLIO.MINIMUM_THRESHOLD)) continue;

        const stockIds = pageItems
            .map((stock) => stock.cID as number)
            .filter((id) => !isFresh(id));
        if (stockIds.length === 0) continue;

        requests.push({page, stockIds});
    }
    return requests;
}
