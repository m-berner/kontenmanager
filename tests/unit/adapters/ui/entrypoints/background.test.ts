/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The background script: the toolbar button, the install hook and the debug-log setting. */

import {beforeEach, describe, expect, it, vi} from "vitest";

import {BROWSER_STORAGE} from "@/domain/constants";

const browserAdapter = {
    tabsQuery: vi.fn(),
    tabsCreate: vi.fn(),
    tabsUpdate: vi.fn(),
    windowsUpdate: vi.fn(),
    removeTab: vi.fn(),
    runtimeOnInstalled: vi.fn(),
    actionOnClicked: vi.fn()
};
const storage = {
    installStorageLocal: vi.fn(),
    getStorage: vi.fn(),
    addStorageChangedListener: vi.fn()
};
const setRuntimeDebugLogs = vi.fn();

vi.mock("@/adapters/containerBackground", () => ({
    createBackgroundAdapters: () => ({browserAdapter, storageAdapter: () => storage})
}));
vi.mock("@/domain/utils/utils", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/domain/utils/utils")>(),
    setRuntimeDebugLogs
}));

const DEBUG_KEY = BROWSER_STORAGE.DEBUG_LOGS.key;
const tab = (id: number, windowId: number | undefined = id * 10) => ({id, windowId});

/** Runs the script afresh and returns the listeners it registered. */
async function start() {
    vi.resetModules();
    await import("@/adapters/ui/entrypoints/background");
    await Promise.resolve();
    return {
        click: browserAdapter.actionOnClicked.mock.calls[0][0] as () => Promise<void>,
        install: browserAdapter.runtimeOnInstalled.mock.calls[0][0] as () => Promise<void>,
        storageChanged: storage.addStorageChangedListener.mock.calls[0][0] as (_changes: object) => void
    };
}

beforeEach(() => {
    vi.resetAllMocks();
    storage.getStorage.mockResolvedValue({});
    browserAdapter.tabsCreate.mockResolvedValue(tab(1));
});

describe("background: toolbar button", () => {
    it("opens the app when no app tab exists", async () => {
        browserAdapter.tabsQuery.mockResolvedValue([]);
        const {click} = await start();

        await click();

        expect(browserAdapter.tabsCreate).toHaveBeenCalledTimes(1);
        expect(browserAdapter.tabsUpdate).not.toHaveBeenCalled();
    });

    it("focuses the open app tab and its window instead of opening another", async () => {
        browserAdapter.tabsQuery.mockResolvedValue([tab(7)]);
        const {click} = await start();

        await click();

        expect(browserAdapter.windowsUpdate).toHaveBeenCalledWith(70);
        expect(browserAdapter.tabsUpdate).toHaveBeenCalledWith(7);
        expect(browserAdapter.tabsCreate).not.toHaveBeenCalled();
        expect(browserAdapter.removeTab).not.toHaveBeenCalled();
    });

    // tabs.query promises no order, so the first one found is not a safe choice.
    it("keeps the oldest of several app tabs, wherever it is in the list, and closes the others", async () => {
        browserAdapter.tabsQuery.mockResolvedValue([tab(9), tab(3), tab(5)]);
        const {click} = await start();

        await click();

        expect(browserAdapter.tabsUpdate).toHaveBeenCalledWith(3);
        expect(browserAdapter.removeTab.mock.calls).toEqual([[9], [5]]);
    });

    it("closes nothing when the tab to keep cannot be focused", async () => {
        browserAdapter.tabsQuery.mockResolvedValue([{id: 3}, tab(5)]);
        const {click} = await start();

        await click();

        expect(browserAdapter.removeTab).not.toHaveBeenCalled();
    });

    it("survives a failing tabs API", async () => {
        browserAdapter.tabsQuery.mockRejectedValue(new Error("tabs"));
        const {click} = await start();

        await expect(click()).resolves.toBeUndefined();
    });
});

describe("background: install and debug logs", () => {
    it("fills in the default settings on install, and survives a failure", async () => {
        const {install} = await start();

        await install();
        expect(storage.installStorageLocal).toHaveBeenCalledTimes(1);

        storage.installStorageLocal.mockRejectedValue(new Error("quota"));
        await expect(install()).resolves.toBeUndefined();
    });

    it.each([[{[DEBUG_KEY]: true}, true], [{}, false]])("applies the stored setting %o at start", async (stored, on) => {
        storage.getStorage.mockResolvedValue(stored);
        await start();

        await vi.waitFor(() => expect(setRuntimeDebugLogs).toHaveBeenCalledWith(on));
    });

    it("follows a later change of the setting and ignores other keys", async () => {
        const {storageChanged} = await start();
        await vi.waitFor(() => expect(setRuntimeDebugLogs).toHaveBeenCalled());
        setRuntimeDebugLogs.mockClear();

        storageChanged({[BROWSER_STORAGE.SKIN.key]: {newValue: "dark"}});
        expect(setRuntimeDebugLogs).not.toHaveBeenCalled();

        storageChanged({[DEBUG_KEY]: {newValue: true}});
        // The key was removed: back to off.
        storageChanged({[DEBUG_KEY]: {oldValue: true}});
        expect(setRuntimeDebugLogs.mock.calls).toEqual([[true], [false]]);
    });
});
