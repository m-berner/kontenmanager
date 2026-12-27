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

/** What `initializeApp` reports; the fetches follow later, see `getStatus`. */
type StartupStatus = Pick<AppStatus, "storage" | "db">;

export type AppAdapter = ReturnType<typeof createAppAdapter>;

export type AppAdapterDeps = {
    storageAdapter: typeof storageAdapter;
    databaseAdapter: DatabaseAdapter;
    fetchAdapter: FetchAdapter;
};

export type AppStores = {
    records: {
        init: (_storesDB: RecordsDbData, _messages: Record<string, string>, _removeAccounts?: boolean) => Promise<void>;
        /**
         * Read by `fetchExternalData` to resolve the display currency, which decides which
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
        /** See `SettingsPort.expectStorageEcho`; used by {@link selectExistingAccount}. */
        expectStorageEcho?: (_key: string, _value: number) => void;
        cancelStorageEcho?: (_key: string, _value: number) => void;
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
    let lastStatusSnapshot: StartupStatus | undefined;
    /**
     * Whether `browser.storage.local` has been read successfully at least once:
     * what `getStatus` reports as `storage: "ok"`. Not inferred from
     * `activeAccountId !== -1`, since -1 is the legitimate "no account" value.
     */
    let storageReadOk = false;

    /**
     * The base FX rates from the last successful fetches, loaded from
     * `BROWSER_STORAGE.LAST_FX_RATES` in Phase 1 and written back after each
     * success. Kept in memory so a fallback is applied in the same tick as the
     * divisor write (see `refreshExchangeRates`), not after a storage read.
     */
    let lastFxRates: Record<string, LastFxRate> = {};

    /** The fetch status when nothing was fetched. A fresh object each time. */
    function noFetch(): AppStatus["fetch"] {
        return {exchanges: false, indexes: false, materials: false};
    }

    /**
     * Creates a default status object with error states
     */
    function createDefaultStatus(): StartupStatus {
        return {
            storage: "error",
            db: "error"
        };
    }

    /**
     * Handles the abort scenario by marking remaining steps as aborted
     */
    function handleAbort(status: StartupStatus): StartupStatus {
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
        status: StartupStatus,
        statusKey: keyof StartupStatus,
        signal?: AbortSignal
    ): Promise<void> {
        const tStart = performance.now();
        await phaseFunction();
        status[statusKey] = signal?.aborted ? "aborted" : "ok";
        logPhaseDuration(phaseName, tStart);
    }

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
     * Copies fetched index, commodity or exchange-rate values into their
     * `runtime.info*` map, warning when a fetch delivered nothing.
     */
    function fillInfoMap(target: Map<string, number>, data: ExchangeData[], section: string): void {
        if (!data.length) {
            log("SERVICES app", {phase: "fillInfoMap", section, warning: "no data"}, "warn");
            return;
        }
        for (const entry of data) {
            target.set(entry.key, entry.value);
        }
        log("SERVICES app", {phase: "fillInfoMap", section, count: data.length});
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
     * Makes the first account active when the stored active id names none.
     *
     * The id lives in `browser.storage.local`, the accounts in IndexedDB, so a crash between the two
     * writes of an import or an account deletion leaves an id without an account. The app would then
     * show no bookings until the user picked an account.
     *
     * A failed write is only logged: the session is right either way, and the next start repairs it
     * again.
     *
     * @returns Whether the active account was changed.
     */
    async function selectExistingAccount(
        settings: AppStores["settings"],
        accounts: AccountDb[]
    ): Promise<boolean> {
        if (accounts.length === 0 || accounts.some((a) => a.cID === settings.activeAccountId)) return false;

        const {key} = BROWSER_STORAGE.ACTIVE_ACCOUNT_ID;
        const id = accounts[0].cID;
        log("SERVICES app", {
            phase: "initializeDatabase",
            warning: "active account does not exist",
            activeAccountId: settings.activeAccountId,
            fallback: id
        }, "warn");

        settings.activeAccountId = id;
        settings.expectStorageEcho?.(key, id);
        try {
            await storage.setStorage(key, id);
        } catch (err) {
            settings.cancelStorageEcho?.(key, id);
            log("SERVICES app: saving the fallback account failed", serializeError(err), "warn");
        }
        return true;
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

        if (signal?.aborted) return;

        try {
            await databaseAdapter.connect();
            if (signal?.aborted) return;

            let databaseStores = await databaseAdapter.getAccountRecords(
                stores.settings.activeAccountId
            );
            if (signal?.aborted) return;

            // The read returns every account, but only the active one's records.
            if (await selectExistingAccount(stores.settings, databaseStores.accountsDB)) {
                databaseStores = await databaseAdapter.getAccountRecords(stores.settings.activeAccountId);
            }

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
     * The display currency and the FX pairs it needs, without touching the
     * rates in use; `null` when no currency could be resolved.
     */
    function findBaseExchangePairs(
        stores: AppStores
    ): { currency: string; basePairs: string[] } | null {
        // The display currency (the active account's, else the app default),
        // never the UI locale: the conversion site divides by rates seeded from
        // exactly these pairs, so both must use the same rule.
        const currency = resolveDisplayCurrency(
            stores.records.accounts.items,
            stores.settings.activeAccountId,
            stores.settings.currency
        );
        if (!currency) {
            log(
                "SERVICES app",
                {phase: "findBaseExchangePairs", warning: "missing currency"},
                "warn"
            );
            return null;
        }

        // Drop the self-pair ("EUREUR"/"USDUSD"): its rate is always 1 and is
        // set by `resolveBaseExchangePairs` instead of fetched.
        const basePairs = [`${currency}${CURRENCIES.USD}`, `${currency}${CURRENCIES.EUR}`].filter(
            (code) => code.substring(0, 3) !== code.substring(3, 6)
        );
        return {currency, basePairs};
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
        const base = findBaseExchangePairs(stores);
        if (!base) return null;
        const {currency} = base;

        // Both divisors are reset on every call, so a failed fetch never leaves
        // the previous display currency's rate in place. 0 means "no rate":
        // `useOnlineStockData` then keeps the previous prices.
        stores.runtime.curUsd = currency === CURRENCIES.USD ? 1 : 0;
        stores.runtime.curEur = currency === CURRENCIES.EUR ? 1 : 0;
        stores.runtime.baseRatesFallback = null;

        return base;
    }

    /** The pairs a settled base-rate fetch did not deliver. */
    function missingPairs(result: PromiseSettledResult<ExchangeData[]>, requested: string[]): string[] {
        const delivered = new Set(result.status === "fulfilled" ? result.value.map((entry) => entry.key) : []);
        return requested.filter((pair) => !delivered.has(pair));
    }

    /**
     * Asks the ECB for the base pairs fx-rate.net did not deliver. Its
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
     * the rate saved from an earlier fetch of the same pair.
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
        // A fulfilled result is not enough: `fetchExchangesData` leaves a failed
        // pair out, so every requested pair must be present. Written to
        // `runtime` only once settled, so the banner does not flash mid-refresh.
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
        saveFxRates(fresh, now);

        // A failed pair falls back to another rate if there is one. `ok` stays
        // false either way, so the banner still reports the failure and names
        // the source and date of the rate in use.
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
        // Through `applyBaseRates` like the ECB rate, so the InfoBar shows the
        // rate every quote is converted with.
        const saved = fallbackFxRates(lastFxRates, missing, now, CACHE_POLICY.FX_LAST_GOOD_MAX_AGE_MS);
        if (saved.length > 0) {
            applyBaseRates(stores, saved.map(({key, value}) => ({key, value})));
            // The older of the two, so the banner never understates the age.
            fallback = {source: "saved", asOf: Math.min(...saved.map((entry) => entry.at))};
            log("SERVICES app", {phase: "applyBaseExchangeResult", saved}, "warn");
        }
        stores.runtime.baseRatesFallback = fallback;
        return ok;
    }

    /** Remembers fetched rates for a later start or a failed fetch. */
    function saveFxRates(fresh: ExchangeData[], now: number): void {
        if (fresh.length === 0) return;
        lastFxRates = rememberFxRates(lastFxRates, fresh, now);
        void storage.setStorage(BROWSER_STORAGE.LAST_FX_RATES.key, lastFxRates).catch((err: unknown) => {
            log("SERVICES app", {phase: "saveFxRates", error: serializeError(err)}, "warn");
        });
    }

    /**
     * Writes base rates into the divisors, and a pair the user also has
     * configured into `infoExchanges`.
     */
    function applyBaseRates(stores: AppStores, data: ExchangeData[]): void {
        processExchangeBase(stores.runtime, data);
        // A base pair the user also has configured is excluded from the info
        // fetch, so its value is copied into infoExchanges here for InfoBar.
        const configured = new Set(stores.settings.exchanges);
        for (const entry of data) {
            if (configured.has(entry.key)) {
                stores.runtime.infoExchanges.set(entry.key, entry.value);
            }
        }
    }

    /**
     * Re-fetches only the FX pairs, for a display currency that changed after
     * boot (an account switch to another `cCurrency`). Without it the divisors
     * would stay those of the boot-time currency, and every quote would be
     * converted with the wrong rate under the new currency's symbol.
     *
     * **Clears the quote cache itself, in the same synchronous step as each
     * divisor write.** That supersedes every fetch still running with the old
     * divisors, before Vue's pre-flush runs `CompanyContent`'s
     * `[curUsd, curEur]` watcher, so the re-fetch that watcher starts is the
     * one that survives. Clearing after awaiting this would discard it.
     *
     * Does not fetch indexes or materials: they do not depend on the currency.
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

        // Same escape hatch as fetchExternalData's — see its comment. The rates
        // still have to match the display currency: the info bar converts the
        // commodity prices already loaded with them.
        if (stores.settings.service === "none") {
            log("SERVICES app", {phase: "refreshExchangeRates", info: "service=none; no fetch"});
            const pairs = resolveBaseExchangePairs(stores)?.basePairs ?? [];
            applyBaseRates(stores, fallbackFxRates(
                lastFxRates, pairs, Date.now(), CACHE_POLICY.FX_LAST_GOOD_MAX_AGE_MS
            ).map(({key, value}) => ({key, value})));
            stores.runtime.clearStocksPages();
            return false;
        }

        if (signal?.aborted) return false;

        const base = resolveBaseExchangePairs(stores);
        if (!base) {
            stores.runtime.clearStocksPages();
            return false;
        }
        // Divisors were just reset — see the doc comment.
        stores.runtime.clearStocksPages();

        // Nothing to fetch: the display currency's only pair is the self-pair,
        // already set to 1 above. Not a failure.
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
        // Same tick as the divisor write, and only when a divisor moved. If none
        // did, the watcher does not fire again, and clearing would discard the
        // fetch it already started with the current divisors.
        if (stores.runtime.curUsd !== usdBefore || stores.runtime.curEur !== eurBefore) {
            stores.runtime.clearStocksPages();
        }
        log("SERVICES app", {phase: "refreshExchangeRates", event: "done", ok});
        return ok;
    }

    /**
     * Fetches current rates for an unchanged display currency, for "Update
     * quotes": an app tab can stay open for days, and the prices it loads must
     * not be converted with the rates of its start.
     *
     * Unlike {@link refreshExchangeRates} it never resets a rate: the one in use
     * is for the right currency, so it stays if the fetch fails. The
     * degraded-fetch banner then names its date. Without a rate in use, a failed
     * fetch takes the same fallbacks as the first load.
     *
     * Does not clear the quote cache; the caller loads every quote afterwards.
     *
     * @param stores - App store instances whose runtime state is updated.
     * @param signal - An optional abort signal.
     */
    async function updateExchangeRates(stores: AppStores, signal?: AbortSignal): Promise<void> {
        if (stores.settings.service === "none") return;
        const base = findBaseExchangePairs(stores);
        if (!base || base.basePairs.length === 0) return;

        const [settled] = await Promise.allSettled([
            fetch.fetchExchangesData(base.basePairs, {signal})
        ]);
        // After a change of the display currency these are the wrong pairs;
        // `refreshExchangeRates` loads the right ones.
        const isOutdated = () => signal?.aborted || findBaseExchangePairs(stores)?.currency !== base.currency;
        if (isOutdated()) return;

        const {runtime} = stores;
        // 0 means "no rate", see `resolveBaseExchangePairs`.
        if (runtime.curUsd === 0 || runtime.curEur === 0) {
            const ecb = await fetchEcbFallback(settled, base.basePairs, signal);
            if (!isOutdated()) applyBaseExchangeResult(stores, settled, base.basePairs, ecb);
            return;
        }

        processFetchResult(settled, (data) => {
            applyBaseRates(stores, data);
            saveFxRates(data, Date.now());
        }, "baseExchanges");

        const missing = missingPairs(settled, base.basePairs);
        runtime.baseRatesOk = missing.length === 0;
        if (missing.length === 0) {
            runtime.baseRatesFallback = null;
        } else if (runtime.baseRatesFallback === null) {
            const dates = missing.flatMap((pair) => lastFxRates[pair]?.at ?? []);
            if (dates.length > 0) runtime.baseRatesFallback = {source: "saved", asOf: Math.min(...dates)};
        }
        log("SERVICES app", {phase: "updateExchangeRates", missing});
    }

    /**
     * Fetches exchange rates, stock indexes, and material prices in parallel
     * (non-critical, fails gracefully). Runs after `initializeApp`, while the
     * app is already in use: on a network that does not answer, this takes
     * until the requests time out. `externalDataLoader.ts` owns the call.
     *
     * @param stores - App store instances whose runtime state is updated.
     * @param signal - An optional abort signal.
     * @returns Status flags indicating which fetch categories succeeded.
     */
    async function fetchExternalData(
        stores: AppStores,
        signal?: AbortSignal
    ): Promise<AppStatus["fetch"]> {
        log("SERVICES app", {
            phase: "fetchExternalData",
            event: "start"
        });

        // In test/e2e scenarios we may disable external fetching by selecting
        // the special provider 'none'. When active, skip all external calls
        // gracefully to avoid noisy alerts and CORS errors in CI.
        if (stores.settings.service === "none") {
            log("SERVICES app", {phase: "fetchExternalData", info: "service=none; skipping"});
            return noFetch();
        }

        const base = resolveBaseExchangePairs(stores);
        if (!base) {
            return noFetch();
        }
        const {basePairs} = base;

        // Exclude from the info list what the base list already covers (the
        // default ["EURUSD"] is the EUR base pair): fetchWithCache does not
        // de-duplicate requests in flight. `applyBaseRates` copies those values
        // into infoExchanges.
        const baseSet = new Set(basePairs);
        const infoPairs = [...stores.settings.exchanges].filter((code) => !baseSet.has(code));

        if (signal?.aborted) {
            return noFetch();
        }

        // Forward the signal, so an aborted startup also stops these requests.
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
            return noFetch();
        }

        // Only when fx-rate.net failed for a base pair; see fetchEcbFallback.
        const ecb = await fetchEcbFallback(exchangesBase, basePairs, signal);
        if (signal?.aborted) {
            return noFetch();
        }

        const runtime = stores.runtime;

        const baseExchangesOk = applyBaseExchangeResult(stores, exchangesBase, basePairs, ecb);

        const infoExchangesOk = processFetchResult(
            exchangesInfo,
            (data) => {
                // Nothing was requested when the base pairs cover every
                // configured exchange (the default); that is not "no data".
                if (infoPairs.length === 0) return;
                fillInfoMap(runtime.infoExchanges, data, "exchanges");
            },
            "exchanges"
        );

        const exchangesOk = baseExchangesOk || infoExchangesOk;

        const indexesOk = processFetchResult(
            indexesInfo,
            (data) => fillInfoMap(runtime.infoIndexes, data, "indexes"),
            "indexes"
        );

        const materialsOk = processFetchResult(
            materialsInfo,
            (data) => fillInfoMap(runtime.infoMaterials, data, "materials"),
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
     * Initialize the application by loading data from storage and database, both
     * critical: a failure throws unless aborted. Does not touch the network, so
     * the app starts with its local data whatever the network does.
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
    ): Promise<StartupStatus> {
        const tAppStart = performance.now();
        log("SERVICES app", {phase: "initializeApp", event: "start"});

        const status = createDefaultStatus();

        try {
            // Abort guard before any work. Every exit path caches the snapshot:
            // `getStatus` needs it to tell "aborted" from "failed".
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
     * Returns the application's current status, derived live from store and
     * connection state, so a later DB disconnect (`connectionManager` closes on
     * `onversionchange`) shows up.
     *
     * The boot snapshot contributes only `"aborted"`: observed live, an aborted
     * phase looks like a failed one, so a remembered `"aborted"` wins over a
     * live `"error"`, but never over a live `"ok"`.
     *
     * @param stores - App store instances used to derive the live snapshot.
     */
    function getStatus(stores: AppStores): AppStatus {
        // storage.local and IndexedDB are independent, so each is reported
        // from its own evidence.
        const dbOk = databaseAdapter.isConnected();
        // A list configured empty has nothing to fetch, so its empty
        // `runtime.info*` map is not a failure. `undefined` (list not passed)
        // keeps the stricter reading.
        const configuredEmpty = (list?: string[]): boolean => list !== undefined && list.length === 0;
        const derived: AppStatus = {
            storage: storageReadOk ? "ok" : "error",
            db: dbOk ? "ok" : "error",
            fetch: {
                // `baseRatesOk` too: a base pair can fail even when another
                // configured pair arrived.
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
        fetchExternalData,
        refreshExchangeRates,
        updateExchangeRates
    };
}
