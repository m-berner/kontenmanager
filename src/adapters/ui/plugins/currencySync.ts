/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import type {Pinia} from "pinia";
import {effectScope, watch} from "vue";

import {resolveDisplayCurrency} from "@/domain/logic";
import {log} from "@/domain/utils/utils";

import type {I18nPlugin} from "@/adapters/ui/plugins/i18n";
import {useAccountsStore} from "@/adapters/ui/stores/accounts";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

/**
 * Keeps the `currency` / `currency3` number formats pointed at the currency the figures on screen are
 * actually in: the active account's.
 *
 * `plugins/i18n.ts` declares those two formats once per locale, with EUR in the `de-DE` block and USD
 * in `en-US`. The currency must not depend on the UI language, so this overrides it. The locale still
 * owns the formatting: `en-US` + EUR renders `€1,234.56`, `de-DE` + EUR renders `1.234,56 €`.
 *
 * It patches the formats rather than the call sites: many templates call `n(value, "currency")`, and
 * passing a currency in each would put the decision in all of them, and leave it out of the next one.
 *
 * `currencyUSD` is deliberately left alone: it means "format as USD" regardless of anything else,
 * because commodity prices are quoted in USD (see the note in `plugins/i18n.ts`).
 *
 * Runs in its own effect scope so entrypoints can start it without a component, exactly like
 * `startThemeSync`.
 *
 * @param pinia - The app's Pinia instance; passed explicitly because this runs
 *   outside `setup()`.
 * @param i18n - The i18n plugin whose formats are patched.
 * @returns A stop function that disposes the watcher.
 */
export function startCurrencySync(pinia: Pinia, i18n: I18nPlugin): () => void {
    const scope = effectScope(true);

    scope.run(() => {
        const settings = useSettingsStore(pinia);
        const accounts = useAccountsStore(pinia);

        watch(
            () => resolveDisplayCurrency(
                accounts.items,
                settings.activeAccountId,
                settings.currency
            ),
            (currency) => {
                // Patched for EVERY configured locale, not just the active one.
                // `getUserLocale()` fixes the locale for the session today, but
                // `fallbackLocale` is "en-US", so a lookup can still resolve
                // through the other block. And leaving that one on its old
                // hardcoded currency is precisely the kind of half-applied
                // setting that shows up as one stray `$` in an otherwise
                // euro-denominated view.
                for (const locale of ["de-DE", "en-US"] as const) {
                    i18n.global.mergeNumberFormat(locale, {
                        currency: {style: "currency", currency, notation: "standard"},
                        currency3: {
                            style: "currency",
                            currency,
                            minimumFractionDigits: 3,
                            maximumFractionDigits: 3,
                            notation: "standard"
                        }
                    });
                }
                log("PLUGINS currencySync: display currency", currency, "info");
            },
            {immediate: true}
        );
    });

    log("PLUGINS currencySync");
    return () => scope.stop();
}
