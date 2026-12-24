/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";

import {createExternalDataLoader} from "@/adapters/ui/composables/externalDataLoader";

/** Every task stays pending until the test ends it. */
function setup() {
    const runtime = {isExternalDataPending: false, areRatesPending: false};
    const task = () => {
        const runs: Array<{ signal: AbortSignal; end: () => void; fail: () => void }> = [];
        const fn = vi.fn((signal: AbortSignal) => new Promise<void>((resolve, reject) => {
            runs.push({signal, end: resolve, fail: () => reject(new Error("offline"))});
        }));
        return {fn, runs};
    };
    const all = task();
    const rates = task();
    const missing = task();
    const loader = createExternalDataLoader({
        runtime, fetchAll: all.fn, refreshRates: rates.fn, fetchMissing: missing.fn
    });
    return {runtime, all, rates, missing, loader};
}

describe("externalDataLoader", () => {
    it.each(["end", "fail"] as const)("is pending from the call until the first load has ended (%s)", async (how) => {
        const {runtime, all, loader} = setup();
        const load = loader.loadAll();
        expect(runtime.isExternalDataPending).toBe(true); // in the same tick

        all.runs[0][how]();
        await load;
        expect(runtime.isExternalDataPending).toBe(false);
    });

    it.each(["onRatesOutdated", "onSelectionChanged"] as const)("%s starts a running first load over", async (change) => {
        const {runtime, all, rates, missing, loader} = setup();
        const first = loader.loadAll();
        const second = loader[change]();

        expect(all.runs[0].signal.aborted).toBe(true);
        all.runs[0].end();
        await first;
        expect(runtime.isExternalDataPending).toBe(true); // the second is still running

        all.runs[1].end();
        await second;
        expect(runtime.isExternalDataPending).toBe(false);
        expect(rates.fn).not.toHaveBeenCalled();
        expect(missing.fn).not.toHaveBeenCalled();
    });

    it("fetches only what is needed after the first load", async () => {
        const {runtime, all, rates, missing, loader} = setup();
        const load = loader.loadAll();
        all.runs[0].end();
        await load;

        void loader.onRatesOutdated();
        void loader.onRatesOutdated();
        void loader.onSelectionChanged();

        expect(rates.runs.map((run) => run.signal.aborted)).toEqual([true, false]);
        expect(missing.fn).toHaveBeenCalledTimes(1);
        expect(all.fn).toHaveBeenCalledTimes(1);
        expect(runtime.isExternalDataPending).toBe(false);
    });

    it.each(["end", "fail"] as const)("marks the rates as pending until the latest refresh has ended (%s)", async (how) => {
        const {runtime, all, rates, loader} = setup();
        const load = loader.loadAll();
        all.runs[0].end();
        await load;

        const first = loader.onRatesOutdated();
        expect(runtime.areRatesPending).toBe(true); // in the same tick
        const second = loader.onRatesOutdated();
        rates.runs[0].end();
        await first;
        expect(runtime.areRatesPending).toBe(true); // the second is still running

        rates.runs[1][how]();
        await second;
        expect(runtime.areRatesPending).toBe(false);
    });

    it("dispose aborts what is running", () => {
        const {all, loader} = setup();
        void loader.loadAll();
        loader.dispose();
        expect(all.runs[0].signal.aborted).toBe(true);
    });
});
