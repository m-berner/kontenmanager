/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** Starting the options page: it must load the stored settings itself, as no app start does it there. */

import {flushPromises} from "@vue/test-utils";
import {defineComponent, h} from "vue";
import {afterEach, expect, it, vi} from "vitest";

import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {BROWSER_STORAGE} from "@/domain/constants";

const createAdapters = vi.fn();
const startThemeSync = vi.fn();
const startCurrencySync = vi.fn();

vi.mock("@/adapters/container", () => ({createAdapters}));
vi.mock("@/adapters/ui/plugins/vuetify", () => ({default: {install: () => undefined}}));
vi.mock("@/adapters/ui/plugins/themeSync", () => ({startThemeSync}));
vi.mock("@/adapters/ui/plugins/currencySync", () => ({startCurrencySync}));
vi.mock("@/adapters/ui/views/OptionsIndex.vue", () => ({
    default: defineComponent({
        setup: () => {
            const settings = useSettingsStore();
            return () => h("main", `${settings.skin}, ${settings.service}`);
        }
    })
}));

afterEach(() => {
    document.body.innerHTML = "";
});

it("shows the stored settings and follows theme and currency", async () => {
    document.body.innerHTML = "<div id=\"options\"></div>";
    createAdapters.mockReturnValue({
        browserAdapter: {getUserLocale: () => "en-US"},
        alertAdapter: {configureAlertSink: vi.fn(), feedbackError: vi.fn()},
        storageAdapter: () => ({
            getStorage: vi.fn().mockResolvedValue({
                [BROWSER_STORAGE.SKIN.key]: "meadow", [BROWSER_STORAGE.SERVICE.key]: "none"
            }),
            setStorage: vi.fn(),
            addStorageChangedListener: vi.fn(() => vi.fn())
        })
    });

    await import("@/adapters/ui/entrypoints/options");
    await flushPromises();

    expect(document.querySelector("#options")!.textContent).toBe("meadow, none");
    expect(startThemeSync).toHaveBeenCalledTimes(1);
    expect(startCurrencySync).toHaveBeenCalledTimes(1);
});
