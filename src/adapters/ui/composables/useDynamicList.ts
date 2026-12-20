/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Adding to and removing from one of the options page's string lists
 * (stock exchanges, currency pairs). Moved out of `DynamicList.vue` (W14
 * step 2) so the input checks, the rate check before saving and the error
 * reporting get ordinary unit tests; the component keeps the labels and the
 * binding to the settings store.
 */

import {ref} from "vue";

import {COMPONENTS} from "@/domain/constants";
import type {DynamicListProps, ExchangeData} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import type {AlertAdapter} from "@/adapters/driven/types";

type TFunction = (key: string) => string;

/** Two different ISO-4217-shaped codes, e.g. "EURCHF". */
export const isCurrencyPair = (code: string): boolean =>
    /^[A-Z]{6}$/.test(code) && code.substring(0, 3) !== code.substring(3, 6);


export type DynamicListDeps = {
    t: TFunction;
    type: DynamicListProps["type"];
    /** The list being edited: the settings store's own array. */
    list: () => string[];
    /** Persists a whole new list; rejects on failure (the store restores its own ref). */
    persist: (_next: string[]) => Promise<void>;
    fetchExchangesData: (_codes: string[]) => Promise<ExchangeData[]>;
    alertAdapter: Pick<AlertAdapter, "feedbackInfo" | "feedbackError">;
};

export function useDynamicList(deps: DynamicListDeps) {
    const {t} = deps;
    const isExchanges = deps.type === COMPONENTS.DYNAMIC_LIST.TYPES.EXCHANGES;

    // `string | null`, not `string`: DynamicList's input is `clearable`, and Vuetify's
    // clear button does not write "" - VTextField wires it to useValidation()'s
    // `reset()`, which assigns `model.value = null`. TypeScript cannot catch the
    // mismatch because the v-model prop is typed `any`, so a `ref<string>` was
    // never contradicted; the first `newItem.trim()` after a clear then threw
    // "Cannot read properties of null" inside the render function and took the
    // whole card down. Same root cause as the `clearable` v-select findings, on
    // the tree's only `clearable` v-text-field.
    const newItem = ref<string | null>("");
    const isAdding = ref<boolean>(false);

    const addItem = async (item: string | null): Promise<void> => {
        log("COMPOSABLES useDynamicList: addItem");
        const trimmedItem = item?.trim() ?? "";
        if (!trimmedItem) return; // Validate input (also covers the cleared `null`)

        // Normalize before the duplicate check, not after: EXCHANGES entries are
        // stored uppercased, so checking the raw (possibly lowercase) input against
        // an already-uppercased list let case variants of the same entry through.
        const normalizedItem = isExchanges
            ? trimmedItem.toUpperCase()
            : trimmedItem;

        // Re-adding an existing entry used to fall through the whole function
        // silently: no message, and `newItem` was not even cleared (that only
        // happened on the success path), so the button looked broken. Tell the user
        // instead of doing nothing.
        if (deps.list().includes(normalizedItem)) {
            await deps.alertAdapter.feedbackInfo(
                t("components.dynamicList.errorTitle"),
                t("components.dynamicList.duplicate")
            );
            return;
        }

        // A currency pair is two different three-letter codes. Anything was
        // accepted before, persisted first and only then fetched, with the result
        // ignored — so a typo such as "EURCHFF" was stored and requested on every
        // later boot.
        if (isExchanges && !isCurrencyPair(normalizedItem)) {
            await deps.alertAdapter.feedbackInfo(
                t("components.dynamicList.errorTitle"),
                t("components.dynamicList.invalidPair")
            );
            return;
        }

        isAdding.value = true; // Start loading

        try {
            if (isExchanges) {
                // Verified BEFORE persisting: a pair the rate source cannot quote is
                // refused instead of stored. fetchExchangesData omits a code that failed
                // rather than rejecting, so an empty result means "no rate".
                //
                // The rate itself is not kept here. DynamicList runs on the options
                // page, whose runtime store nothing reads; it used to be written there
                // and thrown away. The app tab fetches it itself when the new pair
                // reaches it through storage.onChanged (marketDataTopUp.ts).
                // A 0 or non-finite rate is no rate either: the pair would only ever
                // show a meaningless value.
                const rates = await deps.fetchExchangesData([normalizedItem]);
                const rate = rates[0]?.value;
                if (rate === undefined || !Number.isFinite(rate) || rate <= 0) {
                    await deps.alertAdapter.feedbackInfo(
                        t("components.dynamicList.errorTitle"),
                        t("components.dynamicList.noRate")
                    );
                    return;
                }
            }

            await deps.persist([...deps.list(), normalizedItem]);

            newItem.value = "";
        } catch (err) {
            await deps.alertAdapter.feedbackError(t("components.dynamicList.errorTitle"), err, {});
        } finally {
            isAdding.value = false; // Stop loading
        }
    };

    const removeItem = async (n: number): Promise<void> => {
        log("COMPOSABLES useDynamicList: removeItem");
        const removedItem = deps.list()[n];
        if (removedItem === undefined) return;

        try {
            await deps.persist(deps.list().filter((_, index) => index !== n));
        } catch (err) {
            // The list itself is restored by the store. (This used to also remove and
            // restore the pair's rate in `runtime.infoExchanges` — but DynamicList
            // runs on the options page, whose runtime store nothing reads.)
            await deps.alertAdapter.feedbackError(t("components.dynamicList.errorTitle"), err, {});
        }
    };

    return {newItem, isAdding, addItem, removeItem};
}
