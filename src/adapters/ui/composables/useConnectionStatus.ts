/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The title bar's connectivity indicator: probing, and keeping the result
 * current as the browser goes on- and offline. Moved out of `TitleBar.vue`
 * (W14 step 2) so the stale-probe handling gets ordinary unit tests.
 */

import {computed, ref} from "vue";

import {log} from "@/domain/utils/utils";

export type ConnectionState = "checking" | "online" | "offline";

type TFunction = (key: string) => string;

export type ConnectionStatusDeps = {
    t: TFunction;
    fetchIsOk: (_options?: { signal?: AbortSignal }) => Promise<boolean>;
    /** Where the `online`/`offline` events come from; `window` in the app. */
    events?: Pick<Window, "addEventListener" | "removeEventListener">;
};

export function useConnectionStatus(deps: ConnectionStatusDeps) {
    const {t} = deps;
    const events = deps.events ?? window;

    const state = ref<ConnectionState>("checking");
    let probeController: AbortController | null = null;
    let probeSeq = 0;

    /** Icon alias for the current connectivity state — one glyph per state. */
    const icon = computed((): string => {
        switch (state.value) {
            case "online":
                return "$connectionOnline";
            case "offline":
                return "$connectionOffline";
            default:
                return "$connectionChecking";
        }
    });

    /**
     * Color for the connectivity icon. "checking" gets none on purpose: an
     * in-progress probe is not a result, so it inherits the app bar's own color and
     * stays visually quiet.
     *
     * Online is plain `black`, not `success`: a working connection is the normal,
     * uneventful state, and the theme's green washed out against the app bar. Black
     * reads clearly on `secondary` (`#e0e0e0`) in every theme, and leaves color to
     * mean "something needs attention".
     *
     * Offline is `warning`, not `error`: stored records are entirely unaffected by a
     * missing connection — only quotes and rates are — which is the same distinction
     * `views.appIndex.fetchDegradedMessage` already draws in words.
     */
    const color = computed((): string | undefined => {
        switch (state.value) {
            case "online":
                return "black";
            case "offline":
                return "warning";
            default:
                return undefined;
        }
    });

    /**
     * Accessible name and tooltip text for the indicator. Spelled out per state
     * with literal keys rather than an interpolated `t(\`…${state}\`)`, because
     * `scripts/i18n-lint.mjs` resolves keys statically and would report all three as
     * unused.
     */
    const label = computed((): string => {
        switch (state.value) {
            case "online":
                return t("views.titleBar.connection.online");
            case "offline":
                return t("views.titleBar.connection.offline");
            default:
                return t("views.titleBar.connection.checking");
        }
    });

    /**
     * Probes external connectivity and publishes the result.
     *
     * `probeSeq` is a stale-response guard: a probe that was superseded (by a
     * reconnect, or by an authoritative `offline` event) must not write its late
     * answer over the newer one. Aborting the previous controller makes that the
     * common case rather than the race.
     */
    const probe = async (): Promise<void> => {
        log("COMPOSABLES useConnectionStatus: probe");

        const seq = ++probeSeq;
        probeController?.abort();
        probeController = new AbortController();
        const {signal} = probeController;

        state.value = "checking";
        try {
            const online = await deps.fetchIsOk({signal});
            if (seq !== probeSeq) return;
            state.value = online ? "online" : "offline";
        } catch (err) {
            void err;
            if (seq !== probeSeq) return;
            state.value = "offline";
        }
    };

    /** The machine regained a network: the probe is worth re-running. */
    const onBrowserOnline = (): void => {
        void probe();
    };

    /**
     * The machine lost its network. Authoritative — the browser fires this from the
     * OS network state — so it is published directly instead of spending the probe's
     * timeout confirming it. Bumping `probeSeq` first is what keeps an in-flight
     * probe from resolving afterward and reporting "online" again.
     */
    const onBrowserOffline = (): void => {
        probeSeq++;
        probeController?.abort();
        probeController = null;
        state.value = "offline";
    };

    /**
     * Probes now and keeps the result current: the check used to run once at
     * mount and never again, so a browser that restored this tab before the
     * network was up showed "no connection" for the rest of the session — with
     * no way to correct it short of a reload.
     */
    const start = (): void => {
        events.addEventListener("online", onBrowserOnline);
        events.addEventListener("offline", onBrowserOffline);
        void probe();
    };

    const stop = (): void => {
        events.removeEventListener("online", onBrowserOnline);
        events.removeEventListener("offline", onBrowserOffline);
        probeController?.abort();
    };

    return {state, icon, color, label, start, stop};
}
