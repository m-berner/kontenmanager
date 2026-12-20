/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createBrowserAdapter} from "@/adapters/driven/browserAdapter";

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

describe("browserAdapter.isAppTabUrl", () => {
    const APP_URL = "moz-extension://abc123/adapters/ui/entrypoints/app.html";

    beforeEach(() => {
        (globalThis as unknown as { browser: unknown }).browser = {
            runtime: {
                getURL: (path: string) => (path === "adapters/ui/entrypoints/app.html" ? APP_URL : path)
            }
        };
    });

    afterEach(() => {
        delete (globalThis as unknown as { browser?: unknown }).browser;
    });

    it("returns true for the app page's own URL", () => {
        const adapter = createBrowserAdapter();
        expect(adapter.isAppTabUrl(APP_URL)).toBe(true);
    });

    it("returns false for an unrelated URL", () => {
        const adapter = createBrowserAdapter();
        expect(adapter.isAppTabUrl("https://example.com/")).toBe(false);
    });

    it("returns false when the URL is undefined (e.g. a brand-new tab whose navigation hasn't committed yet)", () => {
        const adapter = createBrowserAdapter();
        expect(adapter.isAppTabUrl(undefined)).toBe(false);
    });

    // The router uses createWebHashHistory(), so an app tab's URL gains a
    // "#/route" fragment the moment the user navigates. A strict equality check
    // failed for every app tab except a freshly-loaded one, silently disabling
    // background.ts's tabs.onCreated fast path — the thing that closes a native
    // "Duplicate Tab" result immediately instead of waiting for it to boot.
    it("returns true for a navigated app tab carrying a hash-router fragment", () => {
        const adapter = createBrowserAdapter();
        expect(adapter.isAppTabUrl(`${APP_URL}#/`)).toBe(true);
        expect(adapter.isAppTabUrl(`${APP_URL}#/company`)).toBe(true);
        expect(adapter.isAppTabUrl(`${APP_URL}#/help`)).toBe(true);
    });

    it("still rejects a different extension page that merely shares the prefix", () => {
        const adapter = createBrowserAdapter();
        expect(
            adapter.isAppTabUrl("moz-extension://abc123/adapters/ui/entrypoints/options.html")
        ).toBe(false);
        expect(
            adapter.isAppTabUrl("moz-extension://abc123/adapters/ui/entrypoints/app.html.other")
        ).toBe(false);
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
