/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {nextTick} from "vue";
import type {I18nPlugin} from "@/adapters/ui/plugins/i18n";
import {startCurrencySync} from "@/adapters/ui/plugins/currencySync";
import {useAccountsStore} from "@/adapters/ui/stores/accounts";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {setActiveTestPinia} from "@test/pinia";
import {makeAccountDb} from "@test/usecases";

function setup() {
    const pinia = setActiveTestPinia();
    const mergeNumberFormat = vi.fn();
    const i18n = {global: {mergeNumberFormat}} as unknown as I18nPlugin;
    const lastCurrency = (): string | undefined => {
        const call = mergeNumberFormat.mock.calls.at(-1);
        return (call?.[1] as { currency: { currency: string } } | undefined)?.currency.currency;
    };
    return {pinia, i18n, mergeNumberFormat, lastCurrency};
}

// The printed currency symbol follows the ACTIVE ACCOUNT's currency, with the
// app-level default as the fallback — the same rule useOnlineStockData and
// appAdapter use for conversion.
describe("startCurrencySync", () => {
    it("formats in the app default currency while no account is active", () => {
        const {pinia, i18n, lastCurrency} = setup();
        useSettingsStore(pinia).currency = "USD";

        const stop = startCurrencySync(pinia, i18n);

        expect(lastCurrency()).toBe("USD");
        stop();
    });

    it("switches both locales to the active account's currency", async () => {
        const {pinia, i18n, mergeNumberFormat, lastCurrency} = setup();
        const stop = startCurrencySync(pinia, i18n);
        useAccountsStore(pinia).items = [makeAccountDb({cID: 3, cCurrency: "USD"})];
        mergeNumberFormat.mockClear();

        useSettingsStore(pinia).activeAccountId = 3;
        await nextTick();

        expect(mergeNumberFormat.mock.calls.map((c) => c[0])).toEqual(["de-DE", "en-US"]);
        expect(lastCurrency()).toBe("USD");
        stop();
    });

    it("stops following changes once stopped", async () => {
        const {pinia, i18n, mergeNumberFormat} = setup();
        const stop = startCurrencySync(pinia, i18n);
        stop();
        mergeNumberFormat.mockClear();

        useSettingsStore(pinia).currency = "USD";
        await nextTick();

        expect(mergeNumberFormat).not.toHaveBeenCalled();
    });
});
