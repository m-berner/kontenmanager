/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The quote refresh `AddStock` and `UpdateStock` run after a committed save.
 *
 * Extracted from the two dialogs so it can be tested (a `<script setup>` block
 * is not importable) and so the two cannot drift apart. See
 * `tests/unit/adapters/ui/composables/stockQuoteRefresh.test.ts`.
 *
 * Not a `use*` composable: it holds no reactive state and calls no Vue API.
 */

import {log} from "@/domain/utils/utils";

/** The slice of the runtime store this needs: the two ref-counted loading flags. */
export interface QuoteRefreshRuntime {
    beginDownload: () => void;
    endDownload: () => void;
    beginStockLoading: () => void;
    endStockLoading: () => void;
}

export interface QuoteRefreshDeps {
    runtime: QuoteRefreshRuntime;
    refreshOnlineData: (
        _page: number,
        _options: { stockIds: number[] }
    ) => Promise<unknown>;
}

/**
 * Fetches one stock's quote, bracketed with both loading flags.
 *
 * Both flags, matching every other caller of loadOnlineData/refreshOnlineData
 * (CompanyContent, useHeaderBarActions.updateQuote): without them the table
 * shows no loading state and TitleBar's depot chip stays up while the figures
 * behind it are being recomputed.
 *
 * Never throws. The save before it is already committed; a failure in this
 * purely cosmetic follow-up used to surface as a save error right after the
 * success message, for a record that was saved. It is logged instead.
 *
 * `stockIds` names the row rather than letting `resolvePageStocks` fall back
 * to a positional slice of `portfolio.active`, which fetches rows nobody is
 * looking at once the Company table has been sorted.
 *
 * @param logContext - Prefix for the warning, e.g. "COMPONENTS DIALOGS AddStock"
 */
export async function refreshStockQuote(
    deps: QuoteRefreshDeps,
    page: number,
    stockId: number,
    logContext: string
): Promise<void> {
    const {runtime, refreshOnlineData} = deps;
    runtime.beginDownload();
    runtime.beginStockLoading();
    try {
        await refreshOnlineData(page, {stockIds: [stockId]});
    } catch (refreshErr) {
        log(`${logContext}: post-save quote refresh failed`, refreshErr, "warn");
    } finally {
        runtime.endStockLoading();
        runtime.endDownload();
    }
}

/**
 * `UpdateStock`'s follow-up: refreshes the quote only when the save changed
 * the ISIN.
 *
 * An ISIN correction drops the row's quote (`stocks.update`), and the row's id
 * is unchanged, so `CompanyContent.onCurrentItems` (which compares ids) won't
 * re-fetch it: without this the row stays blank until a manual refresh. Any
 * other edit keeps the quote, so it makes no request.
 *
 * Compares the stored values as they are: the form already normalizes the ISIN
 * (upper case, no whitespace) before it is saved.
 *
 * @returns Whether a refresh ran
 */
export async function refreshQuoteIfIsinChanged(
    deps: QuoteRefreshDeps,
    change: { previousIsin: string; nextIsin: string; stockId: number; page: number }
): Promise<boolean> {
    if (change.nextIsin === change.previousIsin) return false;
    await refreshStockQuote(deps, change.page, change.stockId, "COMPONENTS DIALOGS UpdateStock");
    return true;
}
