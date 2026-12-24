/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Random sequences of what a user can do in the company view while quotes load,
 * with the answers arriving in random order. Whatever happened, every holding
 * must end up with its quote, converted at the current rate: a missing one
 * counts as 0 in the depot total.
 *
 * The loader, `useOnlineStockData` and the stores are real; only the network is
 * faked. The sequences are seeded, so a failure repeats: its message names the
 * seed and the events.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {setActiveTestPinia} from "@test/pinia";
import {createCompanyQuoteLoader} from "@/adapters/ui/composables/companyQuoteLoader";
import {useOnlineStockData} from "@/adapters/ui/composables/useOnlineStockData";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {useStocksStore} from "@/adapters/ui/stores/stocks";
import type {OnlineStorageData, StockItem} from "@/domain/types";

const SEQUENCES = 400;
const PRICE_USD = 150;
/** Stock 7 is only watched, so the depot total does not need its quote. */
const WATCHED_ID = 7;

const pending: Array<() => void> = [];

/** Answers once settled; rejects on abort, like the real adapter. */
const fetchMinRateMaxData = vi.fn(
    (request: OnlineStorageData[], _getStorage: unknown, options: { signal?: AbortSignal }) =>
        new Promise((resolve, reject) => {
            options.signal?.addEventListener("abort", () =>
                reject(Object.assign(new Error("Aborted"), {name: "AbortError"}))
            );
            pending.push(() => resolve({
                data: request.map((r) => ({...r, min: "100", rate: String(PRICE_USD), max: "200", cur: "USD"})),
                failedIsins: []
            }));
        })
);

vi.mock("@/adapters/context", () => ({
    useAdapters: () => ({
        fetchAdapter: {
            fetchMinRateMaxData,
            fetchDateData: vi.fn().mockResolvedValue([]),
            fetchExchangesData: vi.fn().mockResolvedValue([])
        },
        storageAdapter: () => ({getStorage: vi.fn()}),
        alertAdapter: {feedbackInfo: vi.fn(), feedbackError: vi.fn()},
        repositories: {stocks: {updateDates: vi.fn()}}
    })
}));

const stock = (cID: number): StockItem => ({
    cID,
    cCompany: `Company ${cID}`,
    cISIN: `DE${cID}`,
    cSymbol: `S${cID}`,
    cFadeOut: 0,
    cFirstPage: 0,
    cURL: "",
    cMeetingDay: "2999-01-01",
    cQuarterDay: "2999-01-01",
    cAccountNumberID: 1,
    cAskDates: "2999-01-01",
    mValue: 0
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A repeatable random number generator (mulberry32), giving 0 <= n < 1. */
function createRandom(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Runs one sequence; returns what is wrong afterwards, or null. */
async function runSequence(seed: number): Promise<string | null> {
    setActiveTestPinia();
    pending.length = 0;
    const random = createRandom(seed);
    const below = (n: number) => Math.floor(random() * n);

    const stocks = useStocksStore();
    const settings = useSettingsStore();
    const runtime = useRuntimeStore();
    settings.activeAccountId = 1;
    settings.currency = "EUR";
    runtime.curUsd = 1.25;
    settings.stocksPerPage = 2;
    stocks.items = [1, 2, 3, 4, 5, 6, WATCHED_ID].map(stock);

    const errors: unknown[] = [];
    const online = useOnlineStockData((key) => key);
    const loader = createCompanyQuoteLoader({
        runtime,
        getActiveItems: () => stocks.items.map((s) => ({...s, mPortfolio: s.cID === WATCHED_ID ? 0 : 10})),
        getStocksPerPage: () => settings.stocksPerPage,
        ...online,
        reportError: async (err) => {
            errors.push(err);
        }
    });

    const jobs: Array<Promise<unknown>> = [];
    const run = (job: Promise<unknown>) => jobs.push(job.catch((err: Error) => {
        if (err.name !== "AbortError") errors.push(err);
    }));

    let order = stocks.items.map((s) => s.cID);
    let page = 0;
    let updateAll: AbortController | null = null;
    const showRows = () => {
        const first = page * settings.stocksPerPage;
        run(loader.onCurrentItems(order.slice(first, first + settings.stocksPerPage).map((cID) => ({cID}))));
    };
    const settleOne = () => {
        if (pending.length > 0) pending.splice(below(pending.length), 1)[0]();
    };

    // A changed display currency: no rate at first, the new one arrives later.
    let nextRate = 0;
    const ratesArrive = () => {
        if (!runtime.areRatesPending) return;
        runtime.curUsd = nextRate;
        runtime.clearStocksPages();
        runtime.areRatesPending = false;
        run(loader.onDivisorsChanged());
    };

    const events: Record<string, () => void> = {
        page: () => {
            page = below(Math.ceil(order.length / settings.stocksPerPage));
            showRows();
        },
        sort: () => {
            order = [...order].reverse();
            showRows();
        },
        // What adding, editing or deleting a stock does.
        edit: () => runtime.clearStocksPages(),
        rate: () => {
            if (runtime.areRatesPending) return;
            runtime.curUsd += 0.25;
            runtime.clearStocksPages();
            run(loader.onDivisorsChanged());
        },
        pageSize: () => {
            settings.stocksPerPage = settings.stocksPerPage === 2 ? 3 : 2;
            page = 0;
            runtime.clearStocksPages();
            showRows();
        },
        updateAll: () => {
            updateAll?.abort();
            updateAll = new AbortController();
            run(online.refreshAllOnlineData({signal: updateAll.signal}));
        },
        isin: () => {
            const id = 1 + below(6);
            stocks.update({...stocks.getById(id)!, cISIN: `DE${id}-${below(1000)}`});
            run(online.refreshOnlineData(1, {stockIds: [id]}));
        },
        currency: () => {
            if (runtime.areRatesPending) return;
            nextRate = runtime.curUsd + 0.25;
            runtime.areRatesPending = true;
            runtime.curUsd = 0;
            runtime.clearStocksPages();
            run(loader.onDivisorsChanged());
        },
        ratesArrive,
        answer: settleOne
    };
    const names = ["page", "page", "page", "answer", "answer", ...Object.keys(events)];

    run(loader.sweepHoldingPages());
    showRows();
    const history: string[] = [];
    for (let steps = 2 + below(7); steps > 0; steps--) {
        const name = names[below(names.length)];
        history.push(name);
        events[name]();
        await (random() < 0.5 ? Promise.resolve() : flush());
    }

    ratesArrive();
    for (let round = 0; round < 200 && (pending.length > 0 || round < 3); round++) {
        settleOne();
        await flush();
    }
    await Promise.all(jobs);

    const expected = PRICE_USD / runtime.curUsd;
    const wrong = stocks.items
        .filter((s) => s.cID !== WATCHED_ID && Math.abs((s.mValue ?? 0) - expected) > 1e-9)
        .map((s) => `stock ${s.cID}: ${s.mValue} instead of ${expected}`);
    if (runtime.isDownloading) wrong.push("still marked as downloading");
    wrong.push(...errors.map(String));
    return wrong.length > 0 ? `seed ${seed} (${history.join(", ")}): ${wrong.join("; ")}` : null;
}

describe("company view quote loading, random sequences", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("gives every holding its quote in the end", async () => {
        const failures: string[] = [];
        for (let seed = 1; seed <= SEQUENCES; seed++) {
            const failure = await runSequence(seed);
            if (failure !== null) failures.push(failure);
        }

        expect(failures).toEqual([]);
    }, 30_000);
});
