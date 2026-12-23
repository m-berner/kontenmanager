/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {createApp} from "vue";

import {log} from "@/domain/utils/utils";

import {createAdapters} from "@/adapters/container";
import {provideAdapters} from "@/adapters/context";
import {installUnhandledRejectionLogger, installVueGlobalHandlers} from "@/adapters/ui/entrypoints/errorHandling";
import {ensureSingleAppTab, reloadWhenRestoredFromCache} from "@/adapters/ui/entrypoints/singleTabGuard";
import componentsPlugin from "@/adapters/ui/plugins/components";
import {startCurrencySync} from "@/adapters/ui/plugins/currencySync";
import {createI18nPlugin} from "@/adapters/ui/plugins/i18n";
import {createAppPinia} from "@/adapters/ui/plugins/pinia";
import routerPlugin from "@/adapters/ui/plugins/router";
import {startThemeSync} from "@/adapters/ui/plugins/themeSync";
import vuetifyPlugin from "@/adapters/ui/plugins/vuetify";
import {attachStoreTranslate} from "@/adapters/ui/stores/deps";
import AppIndex from "@/adapters/ui/views/AppIndex.vue";

log("ENTRYPOINTS app: module start");

installUnhandledRejectionLogger("app");
reloadWhenRestoredFromCache();

/**
 * Initializes and mounts the main application instance for the app view,
 * unless another app tab is already open — see `ensureSingleAppTab()`.
 */
async function bootstrap(): Promise<void> {
    const adapters = createAdapters();

    if (!(await ensureSingleAppTab(adapters.browserAdapter))) {
        log("ENTRYPOINTS app: another app tab is already open, not mounting");
        return;
    }

    const app = createApp(AppIndex);
    const i18n = createI18nPlugin(adapters.browserAdapter);
    const pinia = createAppPinia(adapters); // inject adapters into pinia
    attachStoreTranslate(pinia, i18n.global.t); // wire the translation function into stores (see stores/deps.ts)

    // Registered here because `connectionManager`'s `onversionchange` default is
    // `window.location.reload()` — an immediate, unannounced hard reload that
    // discards whatever the user has typed into an open dialog. The trigger in
    // practice is an extension update landing while this tab is open, which is
    // not something the user did and gives them no warning.
    //
    // A registered handler replaces that default entirely, so this turns the
    // reload into a non-dismissing alert (`duration: null`) and lets the user
    // finish and save first. The connection is already closed by the time this
    // runs — `connectionManager` closes it before dispatching — so the app is
    // read-only from here on and the alert has to say so.
    //
    // Deliberately after `createAppPinia`, which is what configures the alert
    // sink; before it, `feedbackInfo` would have nowhere to render. Registering
    // the handler itself does not require a live connection.
    //
    // Only the app entrypoint does this. `options.ts` has no dialogs holding
    // unsaved input, so the plain reload is the better answer there.
    adapters.databaseAdapter.onVersionChange(() => {
        log("ENTRYPOINTS app: database versionchange, connection closed", null, "warn");
        void adapters.alertAdapter.feedbackInfo(
            i18n.global.t("mixed.versionChange.title"),
            i18n.global.t("mixed.versionChange.message"),
            {duration: null}
        );
    });

    // The browser closed the connection and it could not be reopened. Without
    // this the user would only find out when the next save fails.
    adapters.databaseAdapter.onConnectionLost(() => {
        void adapters.alertAdapter.feedbackInfo(
            i18n.global.t("mixed.connectionLost.title"),
            i18n.global.t("mixed.connectionLost.message"),
            {duration: null}
        );
    });

    provideAdapters(app, adapters); // inject adapters into vue

    installVueGlobalHandlers(app, "app");

    app.use(pinia);
    app.use(i18n);
    app.use(routerPlugin);
    app.use(vuetifyPlugin);
    app.use(componentsPlugin);

    // Keep theme changes (including cross-context storage updates) in the UI layer.
    startThemeSync(pinia, vuetifyPlugin);
    // Same shape, for the display currency: the active account's cCurrency (or
    // the app default) decides how `n(value, "currency")` renders, instead of
    // the UI language deciding it.
    startCurrencySync(pinia, i18n);
    app.mount("#app");

    log(
        "ENTRYPOINTS app",
        {version: adapters.browserAdapter.manifest().version, mode: import.meta.env.MODE},
        "info"
    );
}

/**
 * Renders a minimal, dependency-free failure notice with a retry.
 *
 * `AppIndex`'s error card only covers failures **after** `app.mount()`.
 * Anything throwing between `createAdapters()` and `mount` would otherwise
 * leave a blank page (`installUnhandledRejectionLogger` reaches the console,
 * not the user).
 *
 * Built with DOM calls rather than a template string because at this point
 * nothing can be assumed: not Vue, not Vuetify, not i18n, not the store deps.
 * `browser.i18n.getMessage` is the one translation source available pre-mount,
 * and it is read defensively for the same reason `domain/errors.ts` avoids the
 * free `browser` variable.
 *
 * Deliberately NOT reached when `ensureSingleAppTab` returns `false`. That path
 * also ends in an unmounted page, and `focusThenClose`'s comment explicitly
 * accepts "stuck open and unmounted (blank page)" as the price of never
 * mounting twice. Showing a "startup failed, retry" button there would invite
 * the user to defeat single-tab enforcement. The distinction is structural
 * rather than a flag: that path returns. This handler only sees a throw.
 */
function renderBootstrapFailure(err: unknown): void {
    const root = document.querySelector("#app");
    if (!root) return;

    const i18n = (globalThis as unknown as {
        browser?: { i18n?: { getMessage?: (_key: string) => string } };
    }).browser?.i18n;
    const translate = (key: string, fallback: string): string => {
        try {
            const message = i18n?.getMessage?.(key);
            return message && message.trim() !== "" ? message : fallback;
        } catch {
            return fallback;
        }
    };

    root.replaceChildren();

    const container = document.createElement("div");
    container.setAttribute("role", "alert");
    container.style.cssText = "padding:2rem;font-family:system-ui,sans-serif;text-align:center";

    const heading = document.createElement("h1");
    heading.style.cssText = "font-size:1.25rem;margin:0 0 .5rem";
    heading.textContent = translate("xx_startup_failed_title", "KontenManager could not start");

    const detail = document.createElement("p");
    detail.style.cssText = "margin:0 0 1.5rem";
    detail.textContent = translate(
        "xx_startup_failed_message",
        "Something went wrong while starting up. Please try again."
    );

    const retry = document.createElement("button");
    retry.type = "button";
    retry.style.cssText = "padding:.5rem 1.5rem;font:inherit;cursor:pointer";
    retry.textContent = translate("xx_startup_failed_retry", "Retry");
    retry.addEventListener("click", () => {
        globalThis.location.reload();
    });

    container.append(heading, detail, retry);
    root.append(container);

    log("ENTRYPOINTS app: bootstrap failed before mount", err, "error");
}

void bootstrap().catch(renderBootstrapFailure);
