/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Loads exchange rates and market data once the app is shown, and again when
 * something they depend on changes.
 *
 * The app does not wait for them: on a network that does not answer, that
 * would hide all local data behind a spinner until every request timed out.
 *
 * Extracted from AppIndex so it can be tested (a `<script setup>` block is not
 * importable).
 */

import {log} from "@/domain/utils/utils";

export interface ExternalDataLoaderDeps {
    runtime: { isExternalDataPending: boolean; areRatesPending: boolean };
    /** `appAdapter.fetchExternalData`: rates, indexes and materials. */
    fetchAll: (_signal: AbortSignal) => Promise<unknown>;
    /** `appAdapter.refreshExchangeRates`: only the rates quotes are converted with. */
    refreshRates: (_signal: AbortSignal) => Promise<unknown>;
    /** `fetchMissingMarketData`: what is selected but has no value yet. */
    fetchMissing: (_signal: AbortSignal) => Promise<unknown>;
}

export function createExternalDataLoader(deps: ExternalDataLoaderDeps) {
    const {runtime} = deps;

    /** A task of which only the latest run counts: a new one aborts the previous. */
    const latestOnly = (name: string, task: (_signal: AbortSignal) => Promise<unknown>) => {
        let current: AbortController | null = null;
        return {
            abort: (): void => {
                current?.abort();
                current = null;
            },
            /** @returns Whether this run was still the latest one when it ended. */
            run: async (): Promise<boolean> => {
                current?.abort();
                const controller = new AbortController();
                current = controller;
                try {
                    await task(controller.signal);
                } catch (err) {
                    // Non-critical: the app is fully usable without these data.
                    log(`COMPOSABLES externalDataLoader: ${name} failed`, err, "warn");
                }
                if (current !== controller) return false;
                current = null;
                return true;
            }
        };
    };

    const all = latestOnly("first load", deps.fetchAll);
    const rates = latestOnly("refreshing exchange rates", deps.refreshRates);
    const missing = latestOnly("newly selected market data", deps.fetchMissing);

    /** The first load. Call it in the tick that shows the app, before any view can load a quote. */
    const loadAll = async (): Promise<void> => {
        runtime.isExternalDataPending = true;
        if (await all.run()) runtime.isExternalDataPending = false;
    };

    // While the first load is running, a change starts it over instead: it was
    // started with the old currency, service or selection, and would overwrite
    // the newer result.

    /** The display currency or the quote service changed. */
    const onRatesOutdated = async (): Promise<void> => {
        if (runtime.isExternalDataPending) {
            await loadAll();
            return;
        }
        runtime.areRatesPending = true;
        if (await rates.run()) runtime.areRatesPending = false;
    };

    /** The selection of exchange rates, indexes or materials changed. */
    const onSelectionChanged = async (): Promise<void> => {
        if (runtime.isExternalDataPending) await loadAll();
        else await missing.run();
    };

    /** Cancels everything in flight; for the component's unmount. */
    const dispose = (): void => {
        for (const task of [all, rates, missing]) task.abort();
    };

    return {loadAll, onRatesOutdated, onSelectionChanged, dispose};
}
