/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {createI18n} from "vue-i18n";

import {log} from "@/domain/utils/utils";

import type {BrowserAdapter} from "@/adapters/driven/types";
import deDE from "@/adapters/ui/_locales/de/gui.json";
import enUS from "@/adapters/ui/_locales/en/gui.json";

const i18nConfig = {
    // Composition mode, declared explicitly: without this option vue-i18n defaults to the Legacy API,
    // which is deprecated in v11 and removed in v12.
    //
    // In Composition mode `i18n.global.locale` is a ref, so it must be assigned through
    // `.locale.value`. A bare assignment would replace the ref with a string, and the locale (texts
    // and `datetimeFormats`) would silently stay at the default "en-US".
    //
    // `as const` is load-bearing. `createI18n`'s return type branches on `(typeof options)["legacy"]
    // extends false`, so a widened `boolean` would hand back `Composer | VueI18n`.
    legacy: false as const,
    locale: "en-US", // Default, will be updated after creation
    fallbackLocale: "en-US",
    messages: {
        "de-DE": deDE,
        "en-US": enUS
    },
    // Every format pins timeZone "UTC": the app's dates are calendar days stored as ISO strings and
    // turned into UTC-midnight Dates (utcDate), so in the system time zone every date would be shown
    // one day early west of UTC. No format here is used for a real point-in-time timestamp.
    datetimeFormats: {
        "de-DE": {
            numeric: {day: "numeric", month: "numeric", year: "numeric", timeZone: "UTC"},
            short: {day: "numeric", month: "short", year: "numeric", timeZone: "UTC"},
            long: {
                day: "numeric",
                month: "short",
                year: "numeric",
                weekday: "short",
                hour: "numeric",
                minute: "numeric",
                timeZone: "UTC"
            }
        },
        "en-US": {
            numeric: {year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC"},
            short: {year: "numeric", month: "short", day: "numeric", timeZone: "UTC"},
            long: {
                year: "numeric",
                month: "short",
                day: "numeric",
                weekday: "short",
                hour: "numeric",
                minute: "numeric",
                timeZone: "UTC"
            }
        }
    },
    numberFormats: {
        // Both locale blocks must define the SAME key set: `fallbackLocale` is
        // "en-US", so on an en-US install a key missing here has no second
        // source, and vue-i18n formats without the currency style.
        "de-DE": {
            currency3: {
                style: "currency",
                currency: "EUR",
                minimumFractionDigits: 3,
                maximumFractionDigits: 3,
                notation: "standard"
            },
            currency: {style: "currency", currency: "EUR", notation: "standard"},
            currencyUSD: {style: "currency", currency: "USD", notation: "standard"},
            decimal: {
                style: "decimal",
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            },
            decimal3: {
                style: "decimal",
                minimumFractionDigits: 3,
                maximumFractionDigits: 3
            },
            integer: {style: "decimal", maximumFractionDigits: 0},
            year: {style: "decimal", maximumFractionDigits: 0, useGrouping: false},
            percent: {
                style: "percent",
                minimumFractionDigits: 1,
                maximumFractionDigits: 2,
                useGrouping: false
            }
        },
        "en-US": {
            currency3: {
                style: "currency",
                currency: "USD",
                minimumFractionDigits: 3,
                maximumFractionDigits: 3,
                notation: "standard"
            },
            currency: {style: "currency", currency: "USD", notation: "standard"},
            // Same absolute currency in both blocks, deliberately: this key
            // means "format as USD" regardless of locale (commodity prices are
            // quoted in USD), unlike `currency`, which follows the locale.
            currencyUSD: {style: "currency", currency: "USD", notation: "standard"},
            decimal: {
                style: "decimal",
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            },
            decimal3: {
                style: "decimal",
                minimumFractionDigits: 3,
                maximumFractionDigits: 3
            },
            integer: {style: "decimal", maximumFractionDigits: 0},
            year: {style: "decimal", maximumFractionDigits: 0, useGrouping: false},
            percent: {
                style: "percent",
                minimumFractionDigits: 1,
                maximumFractionDigits: 2,
                useGrouping: false
            }
        }
    }
} satisfies Parameters<typeof createI18n>[0];

/**
 * Creates the global Vue I18n instance configured with supported locales,
 * number/date formats, and a missing-key logger. Also sets the language of the
 * page itself.
 */
export function createI18nPlugin(
    browserAdapter: Pick<BrowserAdapter, "getUserLocale">
) {
    const i18nInstance = createI18n(i18nConfig);
    // `.value`, not a bare assignment — see the `legacy` note on `i18nConfig`.
    const locale = browserAdapter.getUserLocale();
    i18nInstance.global.locale.value = locale;
    // Tells screen readers which language to read the page in; the HTML files
    // cannot state it, because it follows the browser.
    document.documentElement.lang = locale;
    log("PLUGINS i18n");
    return i18nInstance;
}

export type I18nPlugin = ReturnType<typeof createI18nPlugin>;
