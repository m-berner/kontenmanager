/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createBrowserAdapter} from "@/adapters/driven/browserAdapter";
import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";

describe("browserAdapter.writeBufferToFile", () => {
    let onChangedListeners: Array<(_change: { id: number; state?: { current: string } }) => void>;
    let downloadMock: ReturnType<typeof vi.fn>;
    let revokeObjectURLMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        onChangedListeners = [];
        downloadMock = vi.fn().mockResolvedValue(42);

        (globalThis as unknown as { browser: unknown }).browser = {
            downloads: {
                download: downloadMock,
                onChanged: {
                    addListener: vi.fn((cb: (typeof onChangedListeners)[number]) => {
                        onChangedListeners.push(cb);
                    }),
                    removeListener: vi.fn((cb: (typeof onChangedListeners)[number]) => {
                        onChangedListeners = onChangedListeners.filter((l) => l !== cb);
                    })
                }
            }
        };

        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-url");
        revokeObjectURLMock = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {
        });
    });

    afterEach(() => {
        delete (globalThis as unknown as { browser?: unknown }).browser;
        vi.restoreAllMocks();
    });

    type Change = { id: number; state?: { current: string }; error?: { current: string } };
    const emit = (change: Change): void => {
        for (const listener of [...onChangedListeners]) listener(change);
    };
    /** Lets the awaited `downloads.download()` resolve and register the id. */
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    it("ignores onChanged events for other downloads", async () => {
        const adapter = createBrowserAdapter();
        const written = adapter.writeBufferToFile("{}", "backup.json");
        await flush();

        expect(onChangedListeners).toHaveLength(1);

        // An unrelated download (different id) completing must not revoke
        // this call's blob URL, nor settle this call.
        emit({id: 999, state: {current: "complete"}});

        expect(revokeObjectURLMock).not.toHaveBeenCalled();
        expect(onChangedListeners).toHaveLength(1);

        emit({id: 42, state: {current: "complete"}});
        await expect(written).resolves.toBe(true);
    });

    it("resolves true and releases the blob URL once its own download completes", async () => {
        const adapter = createBrowserAdapter();
        const written = adapter.writeBufferToFile("{}", "backup.json");
        await flush();

        expect(downloadMock).toHaveBeenCalledTimes(1);
        emit({id: 42, state: {current: "complete"}});

        await expect(written).resolves.toBe(true);
        expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:mock-url");
        expect(onChangedListeners).toHaveLength(0);
    });

    it("does not resolve while the download is still in progress", async () => {
        const adapter = createBrowserAdapter();
        let settled = false;
        void adapter.writeBufferToFile("{}", "backup.json").then(() => {
            settled = true;
        });
        await flush();
        emit({id: 42, state: {current: "in_progress"}});
        await flush();

        expect(settled).toBe(false);
    });

    it("sees a completion that arrives before the download id is known", async () => {
        downloadMock.mockImplementationOnce(async () => {
            emit({id: 42, state: {current: "complete"}});
            return 42;
        });
        const adapter = createBrowserAdapter();

        await expect(adapter.writeBufferToFile("{}", "backup.json")).resolves.toBe(true);
        expect(onChangedListeners).toHaveLength(0);
    });

    // The download started, but the file was never written: it must not count
    // as a backup (the export date drives the backup reminder).
    it("throws when its download is interrupted", async () => {
        const adapter = createBrowserAdapter();
        const written = adapter.writeBufferToFile("{}", "backup.json");
        await flush();
        emit({id: 42, state: {current: "interrupted"}, error: {current: "FILE_NO_SPACE"}});

        await expect(written).rejects.toMatchObject({context: {reason: "FILE_NO_SPACE"}});
        expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:mock-url");
        expect(onChangedListeners).toHaveLength(0);
    });

    it("resolves false when the user cancels the download in the downloads panel", async () => {
        const adapter = createBrowserAdapter();
        const written = adapter.writeBufferToFile("{}", "backup.json");
        await flush();
        emit({id: 42, state: {current: "interrupted"}, error: {current: "USER_CANCELED"}});

        await expect(written).resolves.toBe(false);
    });

    it("resolves false when the download never finishes", async () => {
        vi.useFakeTimers();
        try {
            const adapter = createBrowserAdapter();
            const written = adapter.writeBufferToFile("{}", "backup.json");
            await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

            await expect(written).resolves.toBe(false);
            expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:mock-url");
        } finally {
            vi.useRealTimers();
        }
    });

    // Firefox rejects with this text when the user cancels the "Save as"
    // dialog ("Always ask where to save files"); it used to surface as an
    // export error.
    it("resolves false and releases the blob URL when the user cancels the save dialog", async () => {
        downloadMock.mockRejectedValueOnce(new Error("Download canceled by the user"));
        const adapter = createBrowserAdapter();

        await expect(adapter.writeBufferToFile("{}", "backup.json")).resolves.toBe(false);
        expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:mock-url");
        expect(onChangedListeners).toHaveLength(0);
    });

    it("still throws for a download that fails for any other reason", async () => {
        downloadMock.mockRejectedValueOnce(new Error("Invalid filename"));
        const adapter = createBrowserAdapter();

        await expect(adapter.writeBufferToFile("{}", "backup.json")).rejects.toBeTruthy();
    });
});

describe("browserAdapter on Firefox for Android", () => {
    afterEach(() => {
        delete (globalThis as unknown as { browser?: unknown }).browser;
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("downloads through a link, even though browser.downloads exists", async () => {
        vi.useFakeTimers();
        const download = vi.fn();
        (globalThis as unknown as { browser: unknown }).browser = {
            runtime: {getPlatformInfo: vi.fn().mockResolvedValue({os: "android"})},
            downloads: {download}
        };
        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-url");
        const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
        const clicked: Array<[string, string]> = [];
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
            clicked.push([this.href, this.download]);
        });

        await expect(createBrowserAdapter().writeBufferToFile("{}", "backup.json")).resolves.toBe("unconfirmed");

        expect(clicked).toEqual([["blob:mock-url", "backup.json"]]);
        expect(download).not.toHaveBeenCalled();
        expect(document.querySelector("a[download]")).toBeNull();
        expect(revoke).not.toHaveBeenCalled();
        vi.advanceTimersByTime(60 * 1000);
        expect(revoke).toHaveBeenCalledWith("blob:mock-url");
    });

    it("skips focusing a window when there is no windows API", async () => {
        (globalThis as unknown as { browser: unknown }).browser = {};

        await expect(createBrowserAdapter().windowsUpdate(1)).resolves.toBeUndefined();
    });
});

describe("browserAdapter host permissions", () => {
    const ECB = "https://www.ecb.europa.eu/*";
    const FX = "https://fx-rate.net/*";
    let contains: ReturnType<typeof vi.fn>;
    let request: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        contains = vi.fn(async ({origins}: { origins: string[] }) => origins[0] !== ECB);
        request = vi.fn().mockResolvedValue(true);
        (globalThis as unknown as { browser: unknown }).browser = {
            runtime: {getManifest: () => ({host_permissions: [FX, ECB]})},
            permissions: {contains, request}
        };
    });

    afterEach(() => {
        delete (globalThis as unknown as { browser?: unknown }).browser;
    });

    it("lists the manifest origins the browser has not granted", async () => {
        await expect(createBrowserAdapter().missingHostPermissions()).resolves.toEqual([ECB]);
    });

    it("reports none missing when the check itself fails, so it never blocks the app", async () => {
        contains.mockRejectedValue(new Error("no permissions API"));
        await expect(createBrowserAdapter().missingHostPermissions()).resolves.toEqual([]);
    });

    it("requests the given origins and returns the user's answer", async () => {
        await expect(createBrowserAdapter().requestHostPermissions([ECB])).resolves.toBe(true);
        expect(request).toHaveBeenCalledWith({origins: [ECB]});
    });

    it("returns false when the request is rejected", async () => {
        request.mockRejectedValue(new Error("not from a user gesture"));
        await expect(createBrowserAdapter().requestHostPermissions([ECB])).resolves.toBe(false);
    });
});

describe("browserAdapter texts and notifications", () => {
    let getMessage: ReturnType<typeof vi.fn>;
    let create: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        getMessage = vi.fn().mockReturnValue("");
        create = vi.fn().mockResolvedValue("id");
        (globalThis as unknown as { browser: unknown }).browser = {
            i18n: {getMessage},
            runtime: {getURL: (path: string) => path},
            notifications: {create}
        };
    });

    afterEach(() => {
        delete (globalThis as unknown as { browser?: unknown }).browser;
        vi.restoreAllMocks();
    });

    it.each([
        ["the text", {xx_a: "Text", xx_error_code: "Fallback"}, "Text"],
        ["the general error text for an unknown name", {xx_error_code: "Fallback"}, "Fallback"],
        ["the name when there is no text at all", {}, "xx_a"]
    ])("getMessage returns %s", (_name, texts: Record<string, string>, expected) => {
        getMessage.mockImplementation((key: string) => texts[key] ?? "");
        expect(createBrowserAdapter().getMessage("xx_a")).toBe(expected);
    });

    it.each([
        ["de", "de-DE"], ["de-AT", "de-DE"], ["en-GB", "en-US"], ["fr", "en-US"], ["zh-Hans-CN", "en-US"]
    ])("getUserLocale maps %s to %s", (language, expected) => {
        vi.spyOn(navigator, "languages", "get").mockReturnValue([language]);
        expect(createBrowserAdapter().getUserLocale()).toBe(expected);
    });

    it.each([
        ["a text", "saved", "Mod\nsaved"],
        ["several lines", ["one", "two"], "Mod\none\ntwo"],
        ["an Error", new TypeError("bad"), "Mod\nTypeError\nbad"],
        ["anything else", 42, "Mod\nUnknown user message"]
    ])("notifies with %s", async (_name, input, message) => {
        await createBrowserAdapter().showSystemNotification("Mod", input);
        expect(create).toHaveBeenCalledWith(expect.objectContaining({title: "KontenManager", message}));
    });

    it("looks up the text of an app error by its message name", async () => {
        getMessage.mockImplementation((key: string) => (key === "xx_no_active_account" ? "No account" : ""));
        const err = appError("xx_no_active_account", ERROR_CATEGORY.VALIDATION, true);

        await createBrowserAdapter().showSystemNotification("Mod", err);

        expect(create.mock.calls[0][0].message).toBe(`Mod: ${ERROR_CATEGORY.VALIDATION}\nNo account`);
    });

    // A "#" code is not a message name; asking for it makes Firefox log a warning.
    it("does not look up a # code, but shows the error's own message", async () => {
        const err = appError(ERROR_DEFINITIONS.USE_BROWSER.C.CODE, ERROR_CATEGORY.BROWSER_API, true);
        getMessage.mockClear();

        await createBrowserAdapter().showSystemNotification("Mod", err);

        expect(getMessage).not.toHaveBeenCalled();
        expect(create.mock.calls[0][0].message).toBe(`Mod: ${ERROR_CATEGORY.BROWSER_API}\n${err.message}`);
    });

    it("does not fail when the notification does", async () => {
        create.mockRejectedValue(new Error("denied"));
        await expect(createBrowserAdapter().showSystemNotification("Mod", "x")).resolves.toBeUndefined();
    });
});

describe("browserAdapter tabs and windows", () => {
    const APP_URL = "moz-extension://id/adapters/ui/entrypoints/app.html";
    const api = {
        tabs: {create: vi.fn(), getCurrent: vi.fn(), query: vi.fn(), remove: vi.fn(), update: vi.fn()},
        windows: {update: vi.fn()},
        runtime: {getURL: (path: string) => `moz-extension://id/${path}`, openOptionsPage: vi.fn()}
    };

    beforeEach(() => {
        vi.resetAllMocks();
        (globalThis as unknown as { browser: unknown }).browser = api;
    });

    afterEach(() => {
        delete (globalThis as unknown as { browser?: unknown }).browser;
    });

    it("opens, finds and focuses the app's own page", async () => {
        const adapter = createBrowserAdapter();
        await adapter.tabsCreate();
        await adapter.tabsQuery();
        await adapter.tabsUpdate(4);
        await adapter.windowsUpdate(2);

        expect(api.tabs.create).toHaveBeenCalledWith({url: APP_URL, active: true});
        expect(api.tabs.query).toHaveBeenCalledWith({url: APP_URL});
        expect(api.tabs.update).toHaveBeenCalledWith(4, {active: true});
        expect(api.windows.update).toHaveBeenCalledWith(2, {focused: true});
    });

    type Adapter = ReturnType<typeof createBrowserAdapter>;
    it.each([
        ["tabsCreate", api.tabs.create, (a: Adapter) => a.tabsCreate(), "C"],
        ["tabsQuery", api.tabs.query, (a: Adapter) => a.tabsQuery(), "D"],
        ["windowsUpdate", api.windows.update, (a: Adapter) => a.windowsUpdate(1), "E"],
        ["tabsUpdate", api.tabs.update, (a: Adapter) => a.tabsUpdate(1), "F"],
        ["openOptionsPage", api.runtime.openOptionsPage, (a: Adapter) => a.openOptionsPage(), "G"],
        ["removeTab", api.tabs.remove, (a: Adapter) => a.removeTab(1), "K"],
        ["tabsGetCurrent", api.tabs.getCurrent, (a: Adapter) => a.tabsGetCurrent(), "L"]
    ] as const)("%s turns a browser failure into its own app error", async (_name, call, run, key) => {
        call.mockRejectedValue(new Error("browser said no"));

        await expect(run(createBrowserAdapter())).rejects.toMatchObject({
            code: ERROR_DEFINITIONS.USE_BROWSER[key].CODE,
            category: ERROR_CATEGORY.BROWSER_API
        });
    });
});
