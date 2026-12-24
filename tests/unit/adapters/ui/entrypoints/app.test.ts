/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Starting the app page: when it mounts, when it must not, and what the user
 * sees instead. The parts it puts together have their own tests and are stubbed.
 */

import {flushPromises} from "@vue/test-utils";
import {createPinia} from "pinia";
import {defineComponent, h} from "vue";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

import en from "@/adapters/ui/_locales/en/gui.json";

const createAdapters = vi.fn();
const ensureSingleAppTab = vi.fn();
const acquireAppLock = vi.fn();
const plugin = {install: () => undefined};

vi.mock("@/adapters/container", () => ({createAdapters}));
vi.mock("@/adapters/ui/entrypoints/singleTabGuard", () => ({
    acquireAppLock, ensureSingleAppTab, reloadWhenRestoredFromCache: vi.fn()
}));
vi.mock("@/adapters/ui/plugins/components", () => ({default: plugin}));
vi.mock("@/adapters/ui/plugins/router", () => ({default: plugin}));
vi.mock("@/adapters/ui/plugins/vuetify", () => ({default: plugin}));
vi.mock("@/adapters/ui/plugins/pinia", () => ({createAppPinia: () => createPinia()}));
vi.mock("@/adapters/ui/plugins/themeSync", () => ({startThemeSync: vi.fn()}));
vi.mock("@/adapters/ui/plugins/currencySync", () => ({startCurrencySync: vi.fn()}));
vi.mock("@/adapters/ui/views/AppIndex.vue", () => ({
    default: defineComponent({render: () => h("main", "the app")})
}));

const databaseAdapter = {onVersionChange: vi.fn(), onConnectionLost: vi.fn()};
const alertAdapter = {feedbackInfo: vi.fn().mockResolvedValue(undefined)};

async function start(): Promise<HTMLElement> {
    vi.resetModules();
    await import("@/adapters/ui/entrypoints/app");
    await flushPromises();
    return document.querySelector<HTMLElement>("#app")!;
}

beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = "<div id=\"app\"></div>";
    ensureSingleAppTab.mockResolvedValue(true);
    acquireAppLock.mockResolvedValue(true);
    createAdapters.mockReturnValue({
        browserAdapter: {getUserLocale: () => "en-US", manifest: () => ({version: "1"})},
        databaseAdapter,
        alertAdapter
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
});

describe("app entrypoint", () => {
    it("mounts the app", async () => {
        const root = await start();

        expect(root.textContent).toBe("the app");
    });

    // This tab is being closed; a "try again" there would invite a second app.
    it("shows nothing in a second app tab", async () => {
        ensureSingleAppTab.mockResolvedValue(false);
        const root = await start();

        expect(root.innerHTML).toBe("");
        expect(acquireAppLock).not.toHaveBeenCalled();
    });

    it("says that the app is already open when another tab holds the lock", async () => {
        acquireAppLock.mockResolvedValue(false);
        vi.stubGlobal("browser", {i18n: {getMessage: (key: string) => `[${key}]`}});
        const root = await start();

        expect(root.querySelector("[role=alert] h1")?.textContent).toBe("[xx_already_open_title]");
        expect(root.querySelector("p")?.textContent).toBe("[xx_already_open_message]");
        expect(databaseAdapter.onVersionChange).not.toHaveBeenCalled();
    });

    it.each([
        ["is missing", undefined],
        ["has no text", {i18n: {getMessage: () => ""}}],
        ["throws", {
            i18n: {
                getMessage: () => {
                    throw new Error("no i18n");
                }
            }
        }]
    ])("shows a failed start in English when the browser's i18n %s", async (_name, browser) => {
        createAdapters.mockImplementation(() => {
            throw new Error("no container");
        });
        vi.stubGlobal("browser", browser);
        const root = await start();

        expect(root.querySelector("h1")?.textContent).toBe("KontenManager could not start");
        expect(root.querySelector("button")?.textContent).toBe("Retry");
    });

    it("reloads the page on retry", async () => {
        acquireAppLock.mockResolvedValue(false);
        const reload = vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
        const root = await start();

        root.querySelector("button")!.click();

        expect(reload).toHaveBeenCalledTimes(1);
    });

    // Without these the page would reload over an open form, or saving would fail unannounced.
    it.each([
        ["onVersionChange", en.mixed.versionChange],
        ["onConnectionLost", en.mixed.connectionLost]
    ] as const)("tells the user about %s with an alert that stays", async (event, text) => {
        await start();

        databaseAdapter[event].mock.calls[0][0]();

        expect(alertAdapter.feedbackInfo).toHaveBeenCalledWith(text.title, text.message, {duration: null});
    });
});
