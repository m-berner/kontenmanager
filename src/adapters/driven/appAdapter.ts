/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {BROWSER_STORAGE, CACHE_POLICY, CURRENCIES, ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS, isAppError, serializeError} from "@/domain/errors";
import {fallbackFxRates, readLastFxRates, rememberFxRates, resolveDisplayCurrency} from "@/domain/logic";
import type {
    AccountDb,
    AppStatus,
    BaseRatesFallback,
    ExchangeData,
    LastFxRate,
    RecordsDbData,
    StorageDataType
} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import type {Service as DatabaseAdapter} from "@/adapters/driven/database/databaseAdapter";
import type {FetchAdapter} from "@/adapters/driven/fetchAdapter";
import type {storageAdapter} from "@/adapters/driven/storageAdapter";

export type AppAdapter = ReturnType<typeof createAppAdapter>;

/**
 * `browserAdapter` is deliberately absent. It was here only to feed
 * `getCurrencyFromLocale()`, which is gone (see the note above
 * `initializeStorage`) — keeping an unused dependency would misrepresent what
 * this adapter needs and is exactly the dead surface the audit flagged
 * elsewhere in this tree.
 */
export type AppAdapterDeps = {
    storageAdapter: typeof storageAdapter;
    databaseAdapter: DatabaseAdapter;
    fetchAdapter: FetchAdapter;
};

export type AppStores = {
    records: {
        init: (_storesDB: RecordsDbData, _messages: Record<string, string>, _removeAccounts?: boolean) => Promise<void>;
        clean: (_withAccounts?: boolean) => void;
        /**
         * Read by Phase 3 to resolve the display currency, which decides which
         * FX pairs are worth fetching. Safe to read there: Phase 2 has already
         * run `records.init`, so the accounts are loaded.
         */
        accounts: { items: Array<Pick<AccountDb, "cID" | "cCurrency">> };
    };
    settings: {
        init: (_storage: StorageDataType) => void;
        activeAccountId: number;
        exchanges: string[];
        /** The user's configured index list; read by `getStatus`. */
        indexes?: string[];
        /** The user's configured commodity list; read by `getStatus`. */
        materials?: string[];
        service?: string;
        /** App-level default currency; the fallback when no account is active. */
        currency: string;
    };
    runtime: {
        curUsd: number;
        curEur: number;
        /**
         * Whether the last settled base-pair fetch delivered every pair the
         * display currency converts with; see `applyBaseExchangeResult`.
         */
        baseRatesOk: boolean;
        /**
         * What stands in for a failed base pair, with its date, or `null`;
         * see `applyBaseExchangeResult`.
         */
        baseRatesFallback: BaseRatesFallback | null;
        infoExchanges: Map<string, number>;
        infoIndexes: Map<string, number>;
        infoMaterials: Map<string, number>;
        resetTeleport: () => void;
        clearStocksPages: () => void;
    };
};

/**
 * Application initialization and bootstrapping service.
 * Handles app startup, data loading, and external API coordination.
 */
export function createAppAdapter(deps: AppAdapterDeps) {
    const {storageAdapter, databaseAdapter, fetchAdapter} = deps;
    const storage = storageAdapter();
    const fetch = fetchAdapter;

    // Cached result of the last initializeApp call, used by getStatus.
    let lastStatusSnapshot: AppStatus | undefined;
    /**
     * Whether `browser.storage.local` has been read successfully at least once.
     *
     * This is the evidence `getStatus` reports as `storage: "ok"`. It used to
     * infer it from `settings.activeAccountId !== -1`, which conflated "storage
     * never loaded" with "no account is active" — but `-1` is not an error
     * value. It is `BROWSER_STORAGE.ACTIVE_ACCOUNT_ID`'s shipped default and
     * `INDEXED_DB.INVALID_ID`, the documented "no active account" sentinel that
     * `deleteActiveAccountUsecase` and the import path both deliberately write.
     * So a fresh install, or a user who had just deleted their last account, had
     * storage working perfectly and was reported as `storage: "error"`.
     */
    let storageReadOk = false;

    /**
     * The base FX rates from the last successful fetches, loaded from
     * `BROWSER_STORAGE.LAST_FX_RATES` in Phase 1 and written back after each
     * success. Kept in memory so a fallback is applied in the same tick as the
     * divisor write (see `refreshExchangeRates`), not after a storage read.
     */
    let lastFxRates: Record<string, LastFxRate> = {};

    /**
     * Creates a default status object with error states
     */
    function createDefaultStatus(): AppStatus {
        return {
            storage: "error",
            db: "error",
            fetch: {exchanges: false, indexes: false, materials: false}
        };
    }

    /**
     * Handles the abort scenario by marking remaining steps as aborted
     */
    function handleAbort(status: AppStatus): AppStatus {
        status.storage = status.storage === "error" ? "aborted" : status.storage;
        status.db = "aborted";
        return status;
    }

    /**
     * Logs phase duration with optional error
     */
    function logPhaseDuration(
        phase: string,
        startTime: number,
        error?: unknown
    ): void {
        const durationMs = Math.round(performance.now() - startTime);
        const logData: Record<string, unknown> = {phase, durationMs};

        if (error) {
            logData.error = error;
            log("SERVICES app", logData, "error");
        } else {
            log("SERVICES app", logData);
        }
    }

    /**
     * Executes a phase and updates status accordingly
     */
    async function executePhase(
        phaseName: string,
        phaseFunction: () => Promise<void>,
        status: AppStatus,
        statusKey: keyof Pick<AppStatus, "storage" | "db">,
        signal?: AbortSignal
    ): Promise<void> {
        const tStart = performance.now();
        await phaseFunction();
        status[statusKey] = signal?.aborted ? "aborted" : "ok";
        logPhaseDuration(phaseName, tStart);
    }

    /*
     * `getCurrencyFromLocale()` used to live here, deriving the app's currency
     * from `browserAdapter.getUserLocale()` via a region -> ISO-code map. It is
     * gone, along with that map (`CURRENCIES.CODE`), because the derivation
     * itself was the defect: a user's UI language does not tell you what
     * currency their money is in, and treating it as though it did put every
     * eurozone user on a non-German browser onto USD. The currency is now an
     * explicit property of the account (`AccountDb.cCurrency`) with an
     * app-level default (`BROWSER_STORAGE.CURRENCY`), resolved by
     * `resolveDisplayCurrency`.
     *
     * Removed rather than left unused so the mechanism cannot be quietly
     * reintroduced: with the map gone there is no longer a locale -> currency
     * lookup available to reach for.
     */

    /**
     * Processes a fetch result and handles errors consistently
     */
    function processFetchResult<T>(
        result: PromiseSettledResult<T>,
        processor: (_data: T) => void,
        errorSection: string
    ): boolean {
        if (result.status === "fulfilled") {
            processor(result.value);
            return true;
        }

        const wrapped = appError(
            ERROR_DEFINITIONS.SERVICES.APP.FETCH.CODE,
            ERROR_CATEGORY.NETWORK,
            true,
            {section: errorSection, originalError: serializeError(result.reason)}
        );
        log(
            "SERVICES app",
            {phase: "fetchExternalData", section: errorSection, error: wrapped},
            "warn"
        );
        return false;
    }

    /**
     * Process base exchange rate data (USD and EUR)
     */
    function processExchangeBase(runtime: AppStores["runtime"], baseData: ExchangeData[]): void {
        if (!baseData.length) {
            log(
                "SERVICES app: No base exchange data to process",
                null,
                "warn"
            );
            return;
        }

        // Keys are composed as `${localCurrency}${targetCurrency}` (see
        // fetchExternalData), so the target is the suffix. A local-currency
        // check via .includes() would misclassify e.g. "USDEUR" as USD
        // whenever the local currency itself is USD.
        baseData.forEach((data) => {
            if (data.key.endsWith(CURRENCIES.USD)) {
                runtime.curUsd = data.value;
                log("SERVICES app", {
                    phase: "processExchangeBase",
                    key: "USD",
                    value: data.value
                });
            } else if (data.key.endsWith(CURRENCIES.EUR)) {
                runtime.curEur = data.value;
                log("SERVICES app", {
                    phase: "processExchangeBase",
                    key: "EUR",
                    value: data.value
                });
            }
        });
    }

    /**
     * Process exchange rate information
     */
    function processExchangeInfo(runtime: AppStores["runtime"], infoData: ExchangeData[]): void {
        if (!infoData.length) {
            log(
                "SERVICES app",
                {phase: "processExchangeInfo", warning: "no data"},
                "warn"
            );
            return;
        }

        infoData.forEach((data) => {
            runtime.infoExchanges.set(data.key, data.value);
        });

        log("SERVICES app", {
            phase: "processExchangeInfo",
            count: infoData.length
        });
    }

    /**
     * Process stock index information
     */
    function processIndexesInfo(runtime: AppStores["runtime"], indexesData: ExchangeData[]): void {
        if (!indexesData.length) {
            log(
                "SERVICES app",
                {phase: "processIndexesInfo", warning: "no data"},
                "warn"
            );
            return;
        }

        indexesData.forEach((data) => {
            runtime.infoIndexes.set(data.key, data.value);
        });

        log("SERVICES app", {
            phase: "processIndexesInfo",
            count: indexesData.length
        });
    }

    /**
     * Process raw materials information
     */
    function processMaterialsInfo(runtime: AppStores["runtime"], materialsData: ExchangeData[]): void {
        if (!materialsData.length) {
            log(
                "SERVICES app",
                {phase: "processMaterialsInfo", warning: "no data"},
                "warn"
            );
            return;
        }

        materialsData.forEach((data) => {
            runtime.infoMaterials.set(data.key, data.value);
        });

        log("SERVICES app", {
            phase: "processMaterialsInfo",
            count: materialsData.length
        });
    }

    /**
     * Step 1: Initialize storage.
     * Fetches data from browser storage and initializes the settings store.
     *
     * @param stores - App store instances used to seed initial state.
     * @param signal - An optional abort signal.
     */
    async function initializeStorage(
        stores: AppStores,
        signal?: AbortSignal
    ): Promise<void> {
        log("SERVICES app", {
            phase: "initializeStorage",
            event: "start"
        });

        if (signal?.aborted) return;

        try {
            const storageData = await storage.getStorage();
            if (signal?.aborted) return;
            stores.settings.init(storageData);
            lastFxRates = readLastFxRates(storageData[BROWSER_STORAGE.LAST_FX_RATES.key]);
            // Set only after init() returns, so it means "the settings store
            // holds what storage actually contained", not merely "the read
            // resolved". Not set on the aborted path above — an aborted phase
            // is reported as "aborted", never as "ok".
            storageReadOk = true;
        } catch (err) {
            throw appError(
                ERROR_DEFINITIONS.SERVICES.APP.STORAGE.CODE,
                ERROR_CATEGORY.BUSINESS,
                false,
                {originalError: serializeError(err)}
            );
        }

        log("SERVICES app", {
            phase: "initializeStorage",
            event: "done"
        });
    }

    /**
     * Step 2: Initialize the database.
     * Connects to IndexedDB and initializes record stores.
     *
     * @param stores - App store instances used to seed initial state.
     * @param translations - Translation messages for initialization alerts.
     * @param signal - An optional abort signal.
     */
    async function initializeDatabase(
        stores: AppStores,
        translations: Record<string, string>,
        signal?: AbortSignal
    ): Promise<void> {
        log("SERVICES app", {
            phase: "initializeDatabase",
            event: "start"
        });

        // No currency gate here anymore. This function computed
        // getCurrencyFromLocale() purely to throw when it came back empty, then
        // never used the value — a hard failure of the *critical* database
        // phase for something only the *non-critical* phase 3 needs. And phase 3
        // already degrades gracefully on its own when the currency is missing.
        // (Unreachable in practice, since getUserLocale() clamps every locale to
        // "de-DE" or "en-US", but the coupling was backwards.)
        if (signal?.aborted) return;

        try {
            await databaseAdapter.connect();
            if (signal?.aborted) return;

            const databaseStores = await databaseAdapter.getAccountRecords(
                stores.settings.activeAccountId
            );

            if (signal?.aborted) return;
            await stores.records.init(databaseStores, translations);
        } catch (err) {
            // Passed through unwrapped: the UI tells these apart (no Retry).
            if (
                isAppError(err) &&
                (err.code === ERROR_DEFINITIONS.SERVICES.DATABASE.NEWER_VERSION.CODE ||
                    err.code === ERROR_DEFINITIONS.SERVICES.DATABASE.OLDER_VERSION.CODE)
            ) {
                throw err;
            }
            throw appError(
                ERROR_DEFINITIONS.SERVICES.APP.DB.CODE,
                ERROR_CATEGORY.DATABASE,
                false,
                {originalError: serializeError(err)}
            );
        }

        log("SERVICES app", {
            phase: "initializeDatabase",
            event: "done"
        });
    }

    /**
     * Resolves the FX pairs the display currency needs, and seeds the self-pair.
     *
     * Split out of {@link fetchExternalData} so {@link refreshExchangeRates} can
     * reuse it verbatim — the divisor rule must have exactly one definition, for
     * the same reason `resolveDisplayCurrency` does: two copies is how the app
     * ends up fetching a rate for one currency and converting with it into
     * another.
     *
     * @param stores - App store instances; `runtime.curUsd`/`curEur` may be seeded.
     * @returns The display currency and the pairs to fetch, or `null` when no
     *   currency could be resolved.
     */
    function resolveBaseExchangePairs(
        stores: AppStores
    ): { currency: string; basePairs: string[] } | null {
        // The currency the app will actually display and convert into — the
        // active account's, falling back to the app-level default. NOT derived
        // from the UI locale: `useOnlineStockData` divides quotes by
        // `runtime.curUsd`/`curEur`, and those are seeded from exactly the pairs
        // requested here, so if this used a different rule from the conversion
        // site the app would fetch a rate for one currency and convert with it
        // into another.
        const currency = resolveDisplayCurrency(
            stores.records.accounts.items,
            stores.settings.activeAccountId,
            stores.settings.currency
        );
        if (!currency) {
            log(
                "SERVICES app",
                {phase: "resolveBaseExchangePairs", warning: "missing currency"},
                "warn"
            );
            return null;
        }

        const currencyEUR = `${currency}${CURRENCIES.EUR}`;
        const currencyUSD = `${currency}${CURRENCIES.USD}`;

        // Drop the self-pair. When the display currency IS EUR (or USD), one of
        // the two codes above is "EUREUR" ("USDUSD") — a request asking
        // fx-rate.net to convert a currency to itself, whose answer is always 1.
        // That was one guaranteed-useless round trip on every app start, plus a
        // parse that could fail and log a partial-failure warning for a value
        // that never needed fetching. The matching runtime rate is seeded below
        // instead.
        const basePairs = [currencyUSD, currencyEUR].filter(
            (code) => code.substring(0, 3) !== code.substring(3, 6)
        );

        // Both are re-seeded on every call, not just the self-pair. The other
        // one is about to be overwritten by `applyBaseExchangeResult` with a
        // freshly fetched rate. But if that fetch fails, leaving the PREVIOUS
        // display currency's rate in place would convert with a divisor that
        // belongs to a currency no longer on screen. `1` is the honest fallback:
        // it shows the quote unconverted, which is the same choice
        // `useOnlineStockData` and `InfoBar` already make for a missing rate.
        stores.runtime.curUsd = 1;
        stores.runtime.curEur = 1;
        stores.runtime.baseRatesFallback = null;

        return {currency, basePairs};
    }

    /** The pairs a settled base-rate fetch did not deliver. */
    function missingPairs(result: PromiseSettledResult<ExchangeData[]>, requested: string[]): string[] {
        const delivered = new Set(result.status === "fulfilled" ? result.value.map((entry) => entry.key) : []);
        return requested.filter((pair) => !delivered.has(pair));
    }

    /**
     * Asks the ECB for the base pairs fx-rate.net did not deliver (W8). Its
     * reference rates are daily, so they only ever stand in for a failure.
     * Never throws: a failed fallback just leaves the next one to try.
     *
     * Awaited before `applyBaseExchangeResult`, so every divisor is still
     * written in one synchronous step — see `refreshExchangeRates`.
     */
    async function fetchEcbFallback(
        result: PromiseSettledResult<ExchangeData[]>,
        requested: string[],
        signal?: AbortSignal
    ): Promise<{ date: number; rates: ExchangeData[] } | null> {
        const missing = missingPairs(result, requested);
        if (missing.length === 0) return null;
        try {
            const ecb = await fetch.fetchEcbExchangeRates(missing, {signal});
            return ecb.rates.length > 0 ? ecb : null;
        } catch (err) {
            log("SERVICES app", {phase: "fetchEcbFallback", error: serializeError(err)}, "warn");
            return null;
        }
    }

    /**
     * Writes a settled base-pair fetch into `runtime.curUsd`/`curEur`, and
     * copies any pair the user also has configured into `infoExchanges`.
     *
     * Shared by {@link fetchExternalData} and {@link refreshExchangeRates}.
     *
     * A pair fx-rate.net did not deliver falls back, in this order, to the
     * ECB's reference rate (`ecb`, fetched by {@link fetchEcbFallback}) and to
     * the rate saved from an earlier fetch of the same pair (W8).
     *
     * @param stores - App store instances whose runtime state is updated.
     * @param result - The settled `fetchExchangesData` result for the base pairs.
     * @param requested - The base pairs that were asked for.
     * @param ecb - ECB rates for the pairs that failed, or `null`.
     * @returns Whether the fx-rate.net fetch delivered every pair.
     */
    function applyBaseExchangeResult(
        stores: AppStores,
        result: PromiseSettledResult<ExchangeData[]>,
        requested: string[],
        ecb: { date: number; rates: ExchangeData[] } | null = null
    ): boolean {
        // A fulfilled result is not enough: `fetchExchangesData` settles its
        // pairs internally and simply leaves a failed one out. With
        // `exchanges = ["EURUSD", "EURCHF"]` and a failed EURUSD page, `curUsd`
        // stayed at the fallback 1 (every USD-quoted stock shown unconverted
        // as EUR) while EURCHF alone made `getStatus` report exchanges as fine,
        // so the degraded-fetch banner stayed silent. Recorded in `runtime`
        // (reactive) only once the fetch has settled, so the banner neither
        // flashes while a refresh is still running nor misses the result.
        const fulfilled = processFetchResult(
            result,
            (data) => applyBaseRates(stores, data),
            "baseExchanges"
        );
        const fresh = result.status === "fulfilled" ? result.value : [];
        let missing = missingPairs(result, requested);
        const ok = fulfilled && missing.length === 0;
        stores.runtime.baseRatesOk = ok;

        const now = Date.now();
        if (fresh.length > 0) {
            lastFxRates = rememberFxRates(lastFxRates, fresh, now);
            void storage.setStorage(BROWSER_STORAGE.LAST_FX_RATES.key, lastFxRates).catch((err: unknown) => {
                log("SERVICES app", {phase: "applyBaseExchangeResult", error: serializeError(err)}, "warn");
            });
        }

        // W8: a failed pair used to leave its divisor at 1, showing every quote
        // in that currency unconverted: 10-20% off at today's EUR/USD. `ok`
        // stays false either way: the banner still reports the failure, and
        // names the source and date of the rate in use.
        //
        // First the ECB's reference rate (at most a working day old). It is not
        // saved: the saved rates are fx-rate.net's, each with its fetch time.
        let fallback: BaseRatesFallback | null = null;
        const ecbRates = (ecb?.rates ?? []).filter((entry) => missing.includes(entry.key));
        if (ecb && ecbRates.length > 0) {
            applyBaseRates(stores, ecbRates);
            fallback = {source: "ecb", asOf: ecb.date};
            missing = missing.filter((pair) => !ecbRates.some((entry) => entry.key === pair));
            log("SERVICES app", {phase: "applyBaseExchangeResult", ecb: ecbRates}, "warn");
        }

        // Then the rate saved from an earlier fetch of the same pair, if
        // recent enough. Same pair only, so it is always the right currency.
        const saved = fallbackFxRates(lastFxRates, missing, now, CACHE_POLICY.FX_LAST_GOOD_MAX_AGE_MS);
        if (saved.length > 0) {
            processExchangeBase(stores.runtime, saved.map(({key, value}) => ({key, value})));
            // The older of the two, so the banner never understates the age.
            fallback = {source: "saved", asOf: Math.min(...saved.map((entry) => entry.at))};
            log("SERVICES app", {phase: "applyBaseExchangeResult", saved}, "warn");
        }
        stores.runtime.baseRatesFallback = fallback;
        return ok;
    }

    /**
     * Writes base rates into the divisors, and a pair the user also has
     * configured into `infoExchanges`.
     */
    function applyBaseRates(stores: AppStores, data: ExchangeData[]): void {
        processExchangeBase(stores.runtime, data);
        // A base pair the user also has configured (the default ["EURUSD"] IS
        // the EUR-account base USD pair) is excluded from the info fetch to
        // avoid a duplicate request. So its already-fetched value has to land
        // in infoExchanges here or InfoBar would render it blank. Written
        // directly rather than via processExchangeInfo, which logs a "no data"
        // warning for the (normal) empty case.
        const configured = new Set(stores.settings.exchanges);
        for (const entry of data) {
            if (configured.has(entry.key)) {
                stores.runtime.infoExchanges.set(entry.key, entry.value);
            }
        }
    }

    /**
     * Re-fetches only the FX pairs, for a display currency that changed after
     * boot.
     *
     * **Why this is public.** `runtime.curUsd`/`curEur` are the divisors every
     * quote is converted by, and they used to have exactly one writer:
     * {@link fetchExternalData}, reachable only from {@link initializeApp},
     * which runs once at mount. The pairs it fetches are chosen from the
     * currency active *at boot* and the self-pair is seeded to `1`. So
     * switching to an account with the other `cCurrency` left one divisor a
     * stale rate and the other a `1` that was no longer correct. An EUR-quoted
     * stock then displayed its EUR price verbatim as USD (or the mirror image),
     * silently: the only guard downstream is `rawDivisor > 0`, which a
     * stale-but-positive rate passes. The error is the whole FX rate, and it
     * propagates into `mValue`, `mMin`/`mMax`, the derived `mChange`,
     * `calculateTotalDepotValue` and TitleBar's depot chip — while
     * `currencySync` has already relabeled every figure with the NEW currency
     * symbol, so the label was right and the number was wrong.
     *
     * **This clears the quote cache itself, in the same synchronous step as
     * each divisor write** (the reset to 1, and the fetched result). That
     * supersedes every fetch in flight with the old divisors, and it happens
     * before Vue's pre-flush runs `CompanyContent`'s `[curUsd, curEur]`
     * watcher, so the re-fetch that watcher starts is the one that survives.
     * The cache used to be cleared by the caller after awaiting this; by then
     * the watcher's fetch had already started, the clear wiped its page
     * generation, its write-back was discarded, and nothing re-fetched — the
     * visible rows kept the previous currency's figures until the user paged.
     *
     * Deliberately does NOT fetch indexes or materials: those are currency-
     * independent scrapes, and re-running them on every account switch would be
     * three needless requests. Their values are already in `runtime.info*` from
     * boot.
     *
     * @param stores - App store instances whose runtime state is updated.
     * @param signal - An optional abort signal.
     * @returns Whether new rates were fetched and applied.
     */
    async function refreshExchangeRates(
        stores: AppStores,
        signal?: AbortSignal
    ): Promise<boolean> {
        log("SERVICES app", {phase: "refreshExchangeRates", event: "start"});

        // Same escape hatch as fetchExternalData's — see its comment.
        if (stores.settings.service === "none") {
            log("SERVICES app", {phase: "refreshExchangeRates", info: "service=none; skipping"});
            stores.runtime.clearStocksPages();
            return false;
        }

        if (signal?.aborted) return false;

        const base = resolveBaseExchangePairs(stores);
        if (!base) {
            stores.runtime.clearStocksPages();
            return false;
        }
        // Divisors were just reset to 1 — see the doc comment.
        stores.runtime.clearStocksPages();

        // Nothing to fetch: the display currency's only pair is the self-pair,
        // already seeded to 1 above. Not a failure.
        if (base.basePairs.length === 0) {
            log("SERVICES app", {phase: "refreshExchangeRates", info: "self-pair only"});
            stores.runtime.baseRatesOk = true;
            stores.runtime.baseRatesFallback = null;
            return true;
        }

        const [settled] = await Promise.allSettled([
            fetch.fetchExchangesData(base.basePairs, {signal})
        ]);

        if (signal?.aborted) return false;

        const ecb = await fetchEcbFallback(settled, base.basePairs, signal);
        if (signal?.aborted) return false;

        const usdBefore = stores.runtime.curUsd;
        const eurBefore = stores.runtime.curEur;
        const ok = applyBaseExchangeResult(stores, settled, base.basePairs, ecb);
        // Same tick as the divisor write, before the watcher runs — but only
        // when a divisor actually moved. If the fetch failed (or delivered the
        // reset value 1 again), the watcher does not fire a second time, and
        // the fetch it started after the reset above already uses the current
        // divisors: clearing here wiped that fetch's stock claims, so its
        // write-back was discarded and the visible rows stayed stale or blank.
        if (stores.runtime.curUsd !== usdBefore || stores.runtime.curEur !== eurBefore) {
            stores.runtime.clearStocksPages();
        }
        log("SERVICES app", {phase: "refreshExchangeRates", event: "done", ok});
        return ok;
    }

    /**
     * Step 3: Fetch external data (non-critical, fails gracefully).
     * Fetches exchange rates, stock indexes, and material prices in parallel.
     *
     * @param stores - App store instances whose runtime state is updated.
     * @param signal - An optional abort signal.
     * @returns Status flags indicating which fetch categories succeeded.
     */
    async function fetchExternalData(
        stores: AppStores,
        signal?: AbortSignal
    ): Promise<{ exchanges: boolean; indexes: boolean; materials: boolean }> {
        log("SERVICES app", {
            phase: "fetchExternalData",
            event: "start"
        });

        // In test/e2e scenarios we may disable external fetching by selecting
        // the special provider 'none'. When active, skip all external calls
        // gracefully to avoid noisy alerts and CORS errors in CI.
        if (stores.settings.service === "none") {
            log("SERVICES app", {phase: "fetchExternalData", info: "service=none; skipping"});
            return {exchanges: false, indexes: false, materials: false};
        }

        const base = resolveBaseExchangePairs(stores);
        if (!base) {
            return {exchanges: false, indexes: false, materials: false};
        }
        const {basePairs} = base;

        // Exclude from the info list anything the base list already covers.
        // BROWSER_STORAGE.EXCHANGES defaults to ["EURUSD"], which for a de-DE
        // install is exactly `currencyUSD` — so both calls requested the same
        // URL, and they could not share a cache entry: Promise.allSettled starts
        // them in the same tick and fetchWithCache has no in-flight
        // de-duplication (it checks getCache once, misses, and fetches;
        // setCache is only reached after the response resolves). The base
        // results for these codes are copied into infoExchanges below.
        const baseSet = new Set(basePairs);
        const infoPairs = [...stores.settings.exchanges].filter((code) => !baseSet.has(code));

        if (signal?.aborted) {
            return {exchanges: false, indexes: false, materials: false};
        }

        // Forward the signal: these four are the only calls app boot makes
        // unconditionally, and without cancellation an aborted startup left
        // them running (and retrying) against the network with nothing able to
        // stop them.
        const [exchangesBase, exchangesInfo, indexesInfo, materialsInfo] =
            await Promise.allSettled([
                fetch.fetchExchangesData(basePairs, {signal}),
                fetch.fetchExchangesData(infoPairs, {signal}),
                // Only the selected ones: one page each. A selection changed
                // later is fetched by AppIndex's market-data watcher.
                fetch.fetchIndexData({signal, keys: stores.settings.indexes}),
                fetch.fetchMaterialData({signal, keys: stores.settings.materials})
            ]);

        if (signal?.aborted) {
            return {exchanges: false, indexes: false, materials: false};
        }

        // Only when fx-rate.net failed for a base pair; see fetchEcbFallback.
        const ecb = await fetchEcbFallback(exchangesBase, basePairs, signal);
        if (signal?.aborted) {
            return {exchanges: false, indexes: false, materials: false};
        }

        const runtime = stores.runtime;

        const baseExchangesOk = applyBaseExchangeResult(stores, exchangesBase, basePairs, ecb);

        const infoExchangesOk = processFetchResult(
            exchangesInfo,
            (data) => {
                // `infoPairs` is legitimately empty whenever every configured
                // exchange is already covered by the base pair — which is the
                // DEFAULT de-DE case, since BROWSER_STORAGE.EXCHANGES is
                // ["EURUSD"]. fetchExchangesData returns [] for an empty request
                // list, and that is not the "asked for rates and got none"
                // condition processExchangeInfo warns about, so calling it here
                // would log a spurious warning on every boot.
                if (infoPairs.length === 0) return;
                processExchangeInfo(runtime, data);
            },
            "exchanges"
        );

        const exchangesOk = baseExchangesOk || infoExchangesOk;

        const indexesOk = processFetchResult(
            indexesInfo,
            (data) => processIndexesInfo(runtime, data),
            "indexes"
        );

        const materialsOk = processFetchResult(
            materialsInfo,
            (data) => processMaterialsInfo(runtime, data),
            "materials"
        );

        log("SERVICES app", {
            phase: "fetchExternalData",
            event: "done"
        });

        return {
            exchanges: exchangesOk,
            indexes: indexesOk,
            materials: materialsOk
        };
    }

    /**
     * Initialize the application by loading data from storage, database, and external APIs.
     * Critical operations (storage, database) will throw on failure unless aborted.
     * Non-critical operations (exchange rates, indexes, materials) fail gracefully.
     *
     * @param stores - App store instances used throughout initialization.
     * @param translations - Translation object for initializing records.
     * @param signal - Optional AbortSignal to cancel initialization steps.
     * @returns Status object indicating the outcome of each phase.
     * @throws AppError if storage or database initialization fails (when not aborted).
     */
    async function initializeApp(
        stores: AppStores,
        translations: Record<string, string>,
        signal?: AbortSignal
    ): Promise<AppStatus> {
        const tAppStart = performance.now();
        log("SERVICES app", {phase: "initializeApp", event: "start"});

        const status = createDefaultStatus();

        try {
            // Abort guard before any work.
            //
            // Caches the snapshot like every other exit path does. This one did
            // not, which mattered once `getStatus` started deriving live and
            // consulting the snapshot only for the `"aborted"` distinction: a
            // startup aborted before any work ran left no record that it was
            // aborted rather than failed.
            if (signal?.aborted) {
                lastStatusSnapshot = handleAbort(status);
                return lastStatusSnapshot;
            }

            // Step 1: Initialize storage (critical - will throw on failure)
            await executePhase(
                "initializeStorage",
                () => initializeStorage(stores, signal),
                status,
                "storage",
                signal
            );

            if (signal?.aborted) {
                status.db = "aborted";
                lastStatusSnapshot = status;
                return status;
            }

            // Step 2: Initialize the database (critical - will throw on failure)
            await executePhase(
                "initializeDatabase",
                () => initializeDatabase(stores, translations, signal),
                status,
                "db",
                signal
            );

            if (signal?.aborted) {
                lastStatusSnapshot = status;
                return status;
            }

            // Step 3: Fetch external data (non-critical - fails gracefully)
            const tFetchStart = performance.now();
            status.fetch = await fetchExternalData(stores, signal);
            logPhaseDuration("fetchExternalData", tFetchStart);

            logPhaseDuration("initializeApp", tAppStart);
            lastStatusSnapshot = status;
            return status;
        } catch (err) {
            logPhaseDuration("initializeApp", tAppStart, err);
            lastStatusSnapshot = status;

            if (signal?.aborted) {
                return handleAbort(status);
            }

            if (isAppError(err)) {
                throw err;
            }

            throw appError(
                ERROR_DEFINITIONS.SERVICES.APP.OVERALL.CODE,
                ERROR_CATEGORY.BUSINESS,
                true
            );
        }
    }

    /**
     * Resets the application state (useful for testing or logout).
     *
     * @param stores - App store instances to reset.
     */
    async function reset(stores: AppStores): Promise<void> {
        log("SERVICES app", {phase: "reset", event: "start"});

        stores.runtime.resetTeleport();
        stores.runtime.clearStocksPages();
        // `records.clean()`, not `$reset()`: useRecordsStore is a Pinia *setup*
        // store, and setup stores do not implement $reset() — Pinia throws on
        // the call. Nothing invokes reset() today, so this never fired, but the
        // dead code was also broken and would have failed immediately for
        // whoever wired it up.
        stores.records.clean();

        log("SERVICES app", {phase: "reset", event: "done"});
    }

    /**
     * Returns the application's current status, derived live from store and
     * connection state.
     *
     * **Derived first, snapshot second — this is the reverse of what it used to
     * do**, and the reversal is the point. The old body computed `derived` and
     * then returned `lastStatusSnapshot ?? derived`; since the snapshot is
     * assigned on *every* exit path of `initializeApp` (success, abort and the
     * catch), it is always set after boot and `derived` was always discarded.
     * The "otherwise derive a live snapshot" behavior the comment described
     * was reachable only before the app had ever initialized. Wired to a status
     * indicator, that would have frozen at boot-time status and could never
     * reflect a later DB disconnect — which `connectionManager` explicitly
     * performs on `onversionchange`.
     *
     * The snapshot still contributes exactly one thing: `"aborted"`. A phase
     * that was aborted is indistinguishable from a failed one when observed
     * live (both are simply "not ok"), so a remembered `"aborted"` is preferred
     * over a live `"error"` — but never over a live `"ok"`, since a phase that
     * is working now is working now regardless of how boot went.
     *
     * @param stores - App store instances used to derive the live snapshot.
     */
    function getStatus(stores: AppStores): AppStatus {
        // Reuse last known initializeApp status if present, otherwise derive a snapshot.
        //
        // `storage` is reported independently of the database connection:
        // browser.storage.local and IndexedDB are independent subsystems, and
        // deriving one from the other claimed storage was broken whenever the DB
        // merely happened to be disconnected.
        //
        // The evidence is `storageReadOk` — set by Phase 1 when the read
        // completes — rather than `stores.settings.activeAccountId !== -1`,
        // which was a proxy that answered the wrong question: see the flag's own
        // note. `stores` is still the argument for `db`/`fetch`.
        const dbOk = databaseAdapter.isConnected();
        // A list the user configured EMPTY has nothing to fetch, so its empty
        // `runtime.info*` map is not a failure. It used to count as one: remove
        // every entry from e.g. the exchange-rate list and the "data
        // unavailable" banner came up on every boot, with every rate fetched
        // fine. `undefined` (a caller that does not pass the list) keeps the
        // old, stricter reading.
        const configuredEmpty = (list?: string[]): boolean => list !== undefined && list.length === 0;
        const derived: AppStatus = {
            storage: storageReadOk ? "ok" : "error",
            db: dbOk ? "ok" : "error",
            fetch: {
                // `baseRatesOk` too: a failed base pair leaves its divisor at the
                // fallback 1 even when another configured pair arrived.
                exchanges: stores.runtime.baseRatesOk
                    && (configuredEmpty(stores.settings.exchanges) || stores.runtime.infoExchanges.size > 0),
                indexes: configuredEmpty(stores.settings.indexes) || stores.runtime.infoIndexes.size > 0,
                materials: configuredEmpty(stores.settings.materials) || stores.runtime.infoMaterials.size > 0
            }
        };
        if (!lastStatusSnapshot) {
            return derived;
        }

        const preferAborted = (
            live: AppStatus["storage"],
            remembered: AppStatus["storage"]
        ): AppStatus["storage"] => (live === "error" && remembered === "aborted" ? "aborted" : live);

        return {
            storage: preferAborted(derived.storage, lastStatusSnapshot.storage),
            db: preferAborted(derived.db, lastStatusSnapshot.db),
            fetch: derived.fetch
        };
    }

    return {
        getStatus,
        initializeApp,
        refreshExchangeRates,
        reset
    };
}
