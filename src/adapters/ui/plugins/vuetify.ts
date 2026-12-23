/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import "vuetify/styles";
import {
    mdiAccountEdit,
    mdiAccountPlus,
    mdiAccountRemove,
    mdiAlert,
    mdiAlertCircle,
    mdiBellPlus,
    mdiBookEdit,
    mdiBookPlus,
    mdiBookRemove,
    mdiCalculator,
    mdiCheck,
    mdiCheckCircle,
    mdiClose,
    mdiCog,
    mdiConnection,
    mdiCopyright,
    mdiCurrencyEur,
    mdiDatabaseExport,
    mdiDatabaseImport,
    mdiDelete,
    mdiDomain,
    mdiDomainPlus,
    mdiDomainRemove,
    mdiDomainSwitch,
    mdiDotsVertical,
    mdiEmail,
    mdiFileDocumentEdit,
    mdiFileDocumentMinus,
    mdiFileUpload,
    mdiFilterCog,
    mdiFilterPlus,
    mdiFilterRemove,
    mdiFilterSettings,
    mdiHelpCircle,
    mdiHome,
    mdiImage,
    mdiInfinity,
    mdiInformation,
    mdiLanConnect,
    mdiLanDisconnect,
    mdiLanPending,
    mdiMagnify,
    mdiPlus,
    mdiReload,
    mdiScaleBalance,
    mdiShieldAccount,
    mdiStoreEdit
} from "@mdi/js";
import {createVuetify} from "vuetify";
import {aliases, mdi} from "vuetify/iconsets/mdi-svg";

import {log} from "@/domain/utils/utils";

/**
 * Exposing the configured Vuetify instance with custom themes and icon aliases for app setup.
 *
 * All six themes share one status palette, except for `info`. The four severities must look different,
 * because the rest of the app relies on it: `VisualAlertType` in `stores/alerts.ts`, the durations in
 * `alertAdapter`, and `AlertOverlay`'s `:type` binding.
 *
 * **Colors must be hex values, not CSS keywords.** Vuetify's `parseColor` does not know keywords and
 * turns them into something else without an error: `"red"` becomes the pale `#FFEEDD`.
 *
 * ## `info` is per theme, and the values are measured
 *
 * `AlertOverlay` shows it as a `variant="tonal"` `v-alert`, which draws the *text and border in the
 * color itself* on the theme's `surface`. Only `light` has a near-white surface, so each `info` is
 * chosen against *its own* surface. Every one clears WCAG AA (4.5:1) for body text:
 *
 * - light: `#1565C0` on `#eeeeee`, 4.95:1
 * - dark: `#64B5F6` on `#23222B`, 7.10:1
 * - sky: `#031222` on `#3282f6`, 5.08:1
 * - ocean: `#90CAF9` on `#194f7d`, 4.89:1
 * - earth: `#64B5F6` on `#780e12`, 5.07:1
 * - meadow: `#F5FAFF` on `#378222`, 4.57:1
 *
 * `sky` explains the near-black value: its surface is a mid-tone, where no blue reaches 4.5:1 and even
 * pure white manages only 3.71:1. If `sky` is ever restyled, re-measure rather than assuming a lighter
 * blue will do.
 *
 * **Known and deliberately left as is:** `warning`/`error`/`success` are the same in all themes and do
 * not reach that contrast everywhere. `error` is 1.08:1 on `sky`, and `success` (`#90EE90`) about
 * 1.3:1 on `light`.
 */
export const vuetify = createVuetify({
    theme: {
        defaultTheme: "ocean",
        themes: {
            light: {
                dark: false,
                colors: {
                    background: "#e0e0e0",
                    primary: "#eeeeee",
                    surface: "#eeeeee",
                    secondary: "#e0e0e0",
                    warning: "#FFA500",
                    error: "#FF0000",
                    info: "#1565C0",
                    success: "#90EE90"
                }
            },
            dark: {
                dark: true,
                colors: {
                    background: "#121212",
                    primary: "#23222B",
                    surface: "#23222B",
                    secondary: "#e0e0e0",
                    warning: "#FFA500",
                    error: "#FF0000",
                    info: "#64B5F6",
                    success: "#90EE90"
                }
            },
            sky: {
                dark: false,
                colors: {
                    background: "#e0e0e0",
                    primary: "#3282f6",
                    surface: "#3282f6",
                    secondary: "#e0e0e0",
                    warning: "#FFA500",
                    error: "#FF0000",
                    info: "#031222",
                    success: "#90EE90"
                }
            },
            ocean: {
                dark: false,
                colors: {
                    background: "#e0e0e0",
                    primary: "#194f7d",
                    surface: "#194f7d",
                    secondary: "#e0e0e0",
                    warning: "#FFA500",
                    error: "#FF0000",
                    info: "#90CAF9",
                    success: "#90EE90"
                }
            },
            earth: {
                dark: false,
                colors: {
                    background: "#e0e0e0",
                    primary: "#780e12",
                    surface: "#780e12",
                    secondary: "#e0e0e0",
                    warning: "#FFA500",
                    error: "#FF0000",
                    info: "#64B5F6",
                    success: "#90EE90"
                }
            },
            meadow: {
                dark: false,
                colors: {
                    background: "#e0e0e0",
                    primary: "#378222",
                    surface: "#378222",
                    secondary: "#e0e0e0",
                    warning: "#FFA500",
                    error: "#FF0000",
                    info: "#F5FAFF",
                    success: "#90EE90"
                }
            }
        }
    },
    icons: {
        sets: {
            mdi
        },
        defaultSet: "mdi",
        aliases: {
            ...aliases,
            sm: mdiImage,
            home: mdiHome,
            euro: mdiCurrencyEur,
            reload: mdiReload,
            fileUpload: mdiFileUpload,
            addBooking: mdiBookPlus,
            updateBooking: mdiBookEdit,
            deleteBooking: mdiBookRemove,
            addBookingType: mdiFilterPlus,
            editBookingType: mdiFilterCog,
            deleteBookingType: mdiFilterRemove,
            updateBookingType: mdiFilterSettings,
            exportToFile: mdiDatabaseExport,
            importDatabase: mdiDatabaseImport,
            showAccounting: mdiCalculator,
            settings: mdiCog,
            copyright: mdiCopyright,
            link: mdiInfinity,
            close: mdiClose,
            connection: mdiConnection,
            // Three distinct glyphs for TitleBar's connectivity indicator, so
            // "still probing" is not mistaken for "no connection".
            connectionChecking: mdiLanPending,
            connectionOnline: mdiLanConnect,
            connectionOffline: mdiLanDisconnect,
            add: mdiPlus,
            remove: mdiDelete,
            check: mdiCheck,
            dots: mdiDotsVertical,
            addCompany: mdiDomainPlus,
            fadeInCompany: mdiDomainSwitch,
            updateCompany: mdiStoreEdit,
            deleteCompany: mdiDomainRemove,
            showCompany: mdiDomain,
            removeDocument: mdiFileDocumentMinus,
            editDocument: mdiFileDocumentEdit,
            help: mdiHelpCircle,
            privacy: mdiShieldAccount,
            mail: mdiEmail,
            magnify: mdiMagnify,
            addAccount: mdiAccountPlus,
            updateAccount: mdiAccountEdit,
            deleteAccount: mdiAccountRemove,
            showDividend: mdiBellPlus,
            showWinLoss: mdiScaleBalance,
            error: mdiAlertCircle,
            warning: mdiAlert,
            success: mdiCheckCircle,
            info: mdiInformation
        }
    }
});

export default vuetify;

log("PLUGINS vuetify");
