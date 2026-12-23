/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {defineStore} from "pinia";
import {type Ref, ref, toRaw, watch} from "vue";

import {BROWSER_STORAGE} from "@/domain/constants";
import type {StorageDataType, StorageValueType} from "@/domain/types";
import {log, setRuntimeDebugLogs} from "@/domain/utils/utils";

import {getSettingsStoreDeps, getStoreTranslate} from "@/adapters/ui/stores/deps";

/**
 * Pinia store for user-specific application settings and preferences.
 *
 * This store manages UI themes, pagination limits, active account selection,
 * and persistent filter configurations. All state mutations are automatically
 * synchronized with the browser's persistent storage.
 *
 * @module stores/settings
 * @returns Reactive settings state, computed aggregations,
 * and methods to mutate and enrich settings data.
 */
export const useSettingsStore = defineStore(
    "settings" /**
     * A composable function for managing application settings and preferences.
     * Leverages browser storage for persistence and synchronizes changes across contexts.
     *
     * @returns A set of reactive state variables and methods for interacting
     *                   with user settings and preferences.
     *
     * @property {Ref<string>} skin - Currently active UI skin or theme name.
     * @property {Ref<number>} bookingsPerPage - Number of booking records displayed per table page.
     * @property {Ref<number>} stocksPerPage - Number of stock records displayed per table page.
     * @property {Ref<number>} dividendsPerPage - Number of dividend records displayed per table page.
     * @property {Ref<number>} winLossPerPage - Number of win/loss records displayed per table page.
     * @property {Ref<number>} sumsPerPage - Number of summary/total records displayed per table page.
     * @property {Ref<number>} activeAccountId - Identifier of the currently selected bank account.
     *                                           The default value is -1 if no account is selected.
     * @property {Ref<string>} service - Key of the external financial service used for data fetching.
     * @property {Ref<string[]>} materials - List of enabled/visible material categories.
     * @property {Ref<string[]>} markets - List of enabled/visible stock market identifiers.
     * @property {Ref<string[]>} indexes - List of enabled/visible financial indexes.
     * @property {Ref<string[]>} exchanges - List of enabled/visible stock exchange identifiers.
     * @property {Ref<boolean>} debugLogs - Whether `log()` emits structured logs in this
     *                                      build regardless of build mode.
     *
     * @property {Function} init - Initializes the store with values retrieved from browser storage.
     *                             Also sets up a listener for cross-context storage synchronization.
     *
     * @property {Function} setSumsPerPage - Updates the page limit for summary tables.
     * @property {Function} setBookingsPerPage - Updates the page limit for booking tables.
     * @property {Function} setStocksPerPage - Updates the page limit for stock tables.
     * @property {Function} setDividendsPerPage - Updates the page limit for dividend tables.
     * @property {Function} setWinLossPerPage - Updates the page limit for win/loss tables.
     */,
    function () {
        const {storageAdapter, alertAdapter} = getSettingsStoreDeps();
        const {getStorage, setStorage, addStorageChangedListener} = storageAdapter();
        let removeStorageChangeListener: (() => void) | null = null;

        /** Resolves the translated alert title, falling back to English if i18n isn't wired yet. */
        function errorTitle(): string {
            const t = getStoreTranslate();
            return t ? t("stores.settings.errorTitle") : "Settings error";
        }

        /**
         * Every setting persisted in `browser.storage.local`, with its storage
         * key and default. `init` and the `storage.onChanged` listener both
         * loop over this one list, so a setting declared with `persistedRef`
         * is always loaded and always kept in sync — there is no second list
         * to forget it in.
         */
        const persisted: Array<{
            target: Ref<StorageValueType>;
            key: string;
            fallback: () => StorageValueType;
        }> = [];

        /** A ref holding one persisted setting, registered in `persisted`. */
        function persistedRef<T extends StorageValueType>(
            def: { readonly key: string; readonly value: unknown }
        ): Ref<T> {
            const fallback = (): T => cloneStorageValue(def.value as T);
            const target = ref(fallback()) as Ref<T>;
            persisted.push({target: target as Ref<StorageValueType>, key: def.key, fallback});
            return target;
        }

        /** Currently active UI skin or theme name. */
        const skin = persistedRef<string>(BROWSER_STORAGE.SKIN);

        /** Rows per table page, one setting per table. */
        const bookingsPerPage = persistedRef<number>(BROWSER_STORAGE.BOOKINGS_PER_PAGE);
        const stocksPerPage = persistedRef<number>(BROWSER_STORAGE.STOCKS_PER_PAGE);
        const dividendsPerPage = persistedRef<number>(BROWSER_STORAGE.DIVIDENDS_PER_PAGE);
        const winLossPerPage = persistedRef<number>(BROWSER_STORAGE.WIN_LOSS_PER_PAGE);
        const sumsPerPage = persistedRef<number>(BROWSER_STORAGE.SUMS_PER_PAGE);

        /** The selected account's id; -1 (the default) means none. */
        const activeAccountId = persistedRef<number>(BROWSER_STORAGE.ACTIVE_ACCOUNT_ID);

        /** Key of the external financial service used for data fetching. */
        const service = persistedRef<string>(BROWSER_STORAGE.SERVICE);

        /** When the database was last exported (epoch ms; 0 = never). */
        const lastExport = persistedRef<number>(BROWSER_STORAGE.LAST_EXPORT);

        /**
         * App-level default currency — see `BROWSER_STORAGE.CURRENCY`.
         *
         * Not the display currency on its own: that is the active account's
         * `cCurrency`, with this as the fallback. `resolveDisplayCurrency`
         * (`domain/logic.ts`) is the single place those two are combined.
         */
        const currency = persistedRef<string>(BROWSER_STORAGE.CURRENCY);

        /** The materials, markets, indexes and exchange rates the user selected. */
        const materials = persistedRef<string[]>(BROWSER_STORAGE.MATERIALS);
        const markets = persistedRef<string[]>(BROWSER_STORAGE.MARKETS);
        const indexes = persistedRef<string[]>(BROWSER_STORAGE.INDEXES);
        const exchanges = persistedRef<string[]>(BROWSER_STORAGE.EXCHANGES);

        /**
         * Whether `log()` emits structured logs in this (production) build
         * regardless of build mode — see `BROWSER_STORAGE.DEBUG_LOGS` and
         * `domain/utils/utils.ts`'s `setRuntimeDebugLogs`.
         */
        const debugLogs = persistedRef<boolean>(BROWSER_STORAGE.DEBUG_LOGS);

        // Keeps `log()`'s runtime gate in sync with this ref, whatever changes
        // it: one watcher instead of a call at every write site.
        watch(debugLogs, (enabled) => {
            setRuntimeDebugLogs(enabled);
        }, {immediate: true});

        /**
         * Creates a shallow copy of the provided storage value. If the value is an array,
         * it returns a new array containing the elements of the original array. Otherwise,
         * it returns the value unchanged.
         *
         * @param value - The storage value to be cloned. Can be any type that extends StorageValueType.
         * @returns A shallow copy of the provided storage value.
         */
        function cloneStorageValue<T extends StorageValueType>(value: T): T {
            if (Array.isArray(value)) {
                return [...value] as T;
            }
            return value;
        }

        /**
         * Values `updateSetting` has written, per key, whose
         * `storage.onChanged` echo has not arrived yet — oldest first, because
         * echoes arrive in write order. See `applyStorageChange`.
         */
        const pendingEchoes = new Map<string, StorageValueType[]>();

        /**
         * Bound on entries per key. An entry whose echo never arrives (e.g. a
         * write of the value storage already held, for which the browser need
         * not fire onChanged) would otherwise stay forever; dropping the oldest
         * keeps that leak finite, and an echo arrives long before eight newer
         * writes to the same key could pile up.
         */
        const MAX_PENDING_ECHOES_PER_KEY = 8;

        function addPendingEcho(key: string, value: StorageValueType): void {
            const list = pendingEchoes.get(key) ?? [];
            list.push(cloneStorageValue(toRaw(value) as StorageValueType));
            if (list.length > MAX_PENDING_ECHOES_PER_KEY) list.shift();
            pendingEchoes.set(key, list);
        }

        /**
         * For writers that persist a setting with `setStorage` themselves
         * instead of through `updateSetting` (every `activeAccountId` writer):
         * announces the write, so its late echo is consumed rather than applied
         * (see `applyStorageChange`). Call `cancelStorageEcho` with the same
         * value if the write fails.
         */
        function expectStorageEcho(key: string, value: StorageValueType): void {
            addPendingEcho(key, value);
        }

        function cancelStorageEcho(key: string, value: StorageValueType): void {
            consumePendingEcho(key, value);
        }

        /** Removes one pending entry equal to `value`; true when one was found. */
        function consumePendingEcho(key: string, value: StorageValueType): boolean {
            const list = pendingEchoes.get(key);
            if (!list) return false;
            const index = list.findIndex((entry) => isSameStorageValue(entry, value));
            if (index === -1) return false;
            list.splice(index, 1);
            if (list.length === 0) pendingEchoes.delete(key);
            return true;
        }

        /**
         * Compares two storage values for equality. Every setting is a
         * primitive or a flat array of primitives, so a length-plus-element
         * scan is a complete comparison.
         */
        function isSameStorageValue<T extends StorageValueType>(a: T, b: T): boolean {
            if (Array.isArray(a) && Array.isArray(b)) {
                return a.length === b.length && a.every((entry, i) => entry === b[i]);
            }
            return a === b;
        }

        /**
         * Applies changes from a storage event to a specific key in the target reference and executes an optional callback.
         *
         * `browser.storage.onChanged` also fires in the context that wrote, so
         * two kinds of change are ignored:
         *
         * - **One carrying the value this context already holds.** Re-applying
         *   it would hand an array setting a new identity and re-fire every
         *   watcher on it. Compared by value, not by an origin marker, so no
         *   writer has to cooperate.
         * - **A late echo of this context's own earlier write.** With two quick
         *   writes A then B, A's echo arrives while memory holds B and would
         *   flip the setting back to A. `updateSetting` records each value in
         *   `pendingEchoes`, and a matching echo is consumed here. A writer that
         *   records nothing just gets the equality check.
         *
         * @param changes - A record of storage changes keyed by storage keys.
         * @param key - The specific key whose value needs to be updated in the target reference.
         * @param target - A reference that will be updated with the new value from storage.
         * @param fallback - The value when the key was removed from storage.
         */
        function applyStorageChange<T extends StorageValueType>(
            changes: Record<string, browser.storage.StorageChange>,
            key: string,
            target: Ref<T>,
            fallback: T
        ): void {
            const change = changes[key];
            if (!change) return;

            const raw = change.newValue as T | undefined;
            const nextValue = cloneStorageValue(raw ?? fallback);
            const ownWrite = consumePendingEcho(key, nextValue);
            if (ownWrite || isSameStorageValue(target.value, nextValue)) return;

            target.value = nextValue;
        }

        /**
         * Internal helper to update a state property and its corresponding browser storage entry.
         *
         * @param refVar - The reactive reference to update.
         * @param key - The key used in browser storage.
         * @param value - The new value to apply.
         * @param options - See `rethrow`.
         * @param options.rethrow - Re-throw a failed persist (after reverting the
         *        optimistic value) instead of reporting it through the global
         *        alert. For callers that surface failures in their own place:
         *        `CheckboxGrid` renders an inline `v-alert` beside the checkbox
         *        whose toggle was just rolled back, and `DynamicList` needs to
         *        know a write failed so it can restore the exchange rate it
         *        removed alongside the entry. Neither can act on an error this
         *        function has already swallowed.
         */
        async function updateSetting<T extends StorageValueType>(
            refVar: Ref<T>,
            key: string,
            value: T,
            options: { rethrow?: boolean } = {}
        ) {
            const prev = refVar.value;
            refVar.value = value;
            // Not for a no-op write: storage need not fire onChanged when the
            // stored value does not change, and an entry whose echo never comes
            // would later swallow a genuine external change to that value.
            const recorded = !isSameStorageValue(toRaw(prev) as T, toRaw(value) as T);
            if (recorded) addPendingEcho(key, value);
            try {
                await setStorage(key, value);
            } catch (err) {
                // A failed write fires no onChanged event, so no echo will come
                // to consume the entry just recorded.
                if (recorded) consumePendingEcho(key, value);
                // Roll back only if this call's optimistic value is still current;
                // a later overlapping call may already have persisted a newer one.
                // Compared through `toRaw`: an array ref's `.value` is a reactive
                // proxy, never the array that was assigned.
                if (toRaw(refVar.value) === toRaw(value)) {
                    refVar.value = prev;
                }
                if (options.rethrow) throw err;
                await alertAdapter.feedbackError(errorTitle(), err, {});
            }
        }

        /**
         * Loads settings from browser storage and initializes the store.
         * Useful for contexts that don't run the full app bootstrap (e.g., option page).
         */
        async function load(): Promise<void> {
            try {
                const storage = await getStorage();
                init(storage);
            } catch (err) {
                await alertAdapter.feedbackError(errorTitle(), err, {});
            }
        }

        /**
         * Initializes the store with values retrieved from browser storage.
         *
         * @param storage - Object containing all persisted settings.
         */
        function init(storage: StorageDataType): void {
            log("STORES settings: init");

            for (const setting of persisted) {
                const raw = storage[setting.key as keyof StorageDataType] as StorageValueType | undefined;
                setting.target.value = cloneStorageValue(raw ?? setting.fallback());
            }

            // Start listening for external changes (cross-context sync)
            if (removeStorageChangeListener) {
                removeStorageChangeListener();
                removeStorageChangeListener = null;
            }

            removeStorageChangeListener = addStorageChangedListener((changes) => {
                log("STORES settings: cross-context sync");
                for (const setting of persisted) {
                    applyStorageChange(changes, setting.key, setting.target, setting.fallback());
                }
            });
        }

        /** The current value of every persisted setting, under its storage key. */
        function snapshot(): StorageDataType {
            return Object.fromEntries(
                persisted.map(({key, target}) => [key, cloneStorageValue(toRaw(target.value) as StorageValueType)])
            ) as StorageDataType;
        }

        /**
         * Applies and persists the given settings, e.g. those of a backup. The
         * others keep their value. One that cannot be saved does not stop the
         * rest; the first failure is reported once.
         */
        async function restore(values: StorageDataType): Promise<void> {
            let firstError: unknown = null;
            for (const {key, target} of persisted) {
                const value = values[key as keyof StorageDataType] as StorageValueType | undefined;
                if (value === undefined) continue;
                try {
                    await updateSetting(target, key, cloneStorageValue(value), {rethrow: true});
                } catch (err) {
                    firstError ??= err;
                }
            }
            if (firstError !== null) await alertAdapter.feedbackError(errorTitle(), firstError, {});
        }

        /**
         * Updates the page limit for summary tables.
         * @param v - New items per page limit.
         */
        async function setSumsPerPage(v: number): Promise<void> {
            await updateSetting(sumsPerPage, BROWSER_STORAGE.SUMS_PER_PAGE.key, v);
        }

        /**
         * Updates the page limit for booking tables.
         * @param v - New items per page limit.
         */
        async function setBookingsPerPage(v: number): Promise<void> {
            await updateSetting(bookingsPerPage, BROWSER_STORAGE.BOOKINGS_PER_PAGE.key, v);
        }

        /**
         * Updates the page limit for stock tables.
         * @param v - New items per page limit.
         */
        async function setStocksPerPage(v: number): Promise<void> {
            await updateSetting(stocksPerPage, BROWSER_STORAGE.STOCKS_PER_PAGE.key, v);
        }

        /**
         * Updates the page limit for dividend tables.
         * @param v - New items per page limit.
         */
        async function setDividendsPerPage(v: number): Promise<void> {
            await updateSetting(dividendsPerPage, BROWSER_STORAGE.DIVIDENDS_PER_PAGE.key, v);
        }

        /**
         * Updates the page limit for win/loss tables.
         * @param v - New items per page limit.
         */
        async function setWinLossPerPage(v: number): Promise<void> {
            await updateSetting(winLossPerPage, BROWSER_STORAGE.WIN_LOSS_PER_PAGE.key, v);
        }

        /** Updates the active UI skin/theme. */
        async function setSkin(v: string): Promise<void> {
            await updateSetting(skin, BROWSER_STORAGE.SKIN.key, v);
        }

        /** Updates the active market data provider. */
        async function setService(v: string): Promise<void> {
            await updateSetting(service, BROWSER_STORAGE.SERVICE.key, v);
        }

        /** Records when the database was last exported (epoch ms). */
        async function setLastExport(v: number): Promise<void> {
            await updateSetting(lastExport, BROWSER_STORAGE.LAST_EXPORT.key, v);
        }

        /**
         * Updates the app-level default currency.
         *
         * Affects newly created accounts and the no-account display fallback.
         * It deliberately does NOT rewrite existing accounts' `cCurrency`:
         * those denote what their stored booking amounts actually are, and
         * changing that here would relabel real money without converting it.
         */
        async function setCurrency(v: string): Promise<void> {
            await updateSetting(currency, BROWSER_STORAGE.CURRENCY.key, v);
        }

        /**
         * The four list settings edited on the options page. `CheckboxGrid` and
         * `DynamicList` pass `{rethrow: true}`: each reports failures in its own
         * surface, so the global alert would be a duplicate.
         */
        async function setIndexes(v: string[], options: { rethrow?: boolean } = {}): Promise<void> {
            await updateSetting(indexes, BROWSER_STORAGE.INDEXES.key, v, options);
        }

        async function setMaterials(v: string[], options: { rethrow?: boolean } = {}): Promise<void> {
            await updateSetting(materials, BROWSER_STORAGE.MATERIALS.key, v, options);
        }

        async function setMarkets(v: string[], options: { rethrow?: boolean } = {}): Promise<void> {
            await updateSetting(markets, BROWSER_STORAGE.MARKETS.key, v, options);
        }

        async function setExchanges(v: string[], options: { rethrow?: boolean } = {}): Promise<void> {
            await updateSetting(exchanges, BROWSER_STORAGE.EXCHANGES.key, v, options);
        }

        /** Updates the debug-logging toggle; the `debugLogs` watcher applies it. */
        async function setDebugLogs(v: boolean): Promise<void> {
            await updateSetting(debugLogs, BROWSER_STORAGE.DEBUG_LOGS.key, v);
        }

        return {
            skin,
            bookingsPerPage,
            stocksPerPage,
            dividendsPerPage,
            winLossPerPage,
            sumsPerPage,
            activeAccountId,
            service,
            currency,
            materials,
            markets,
            indexes,
            exchanges,
            debugLogs,
            lastExport,
            load,
            init,
            snapshot,
            restore,
            setCurrency,
            setSkin,
            setSumsPerPage,
            setBookingsPerPage,
            setDividendsPerPage,
            setWinLossPerPage,
            setStocksPerPage,
            setService,
            setLastExport,
            expectStorageEcho,
            cancelStorageEcho,
            setIndexes,
            setMaterials,
            setMarkets,
            setExchanges,
            setDebugLogs
        };
    }
);

log("STORES settings");
