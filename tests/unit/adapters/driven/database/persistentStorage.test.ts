/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {requestPersistentStorage} from "@/adapters/driven/database/persistentStorage";

describe("requestPersistentStorage", () => {
    let persisted: ReturnType<typeof vi.fn>;
    let persist: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        persisted = vi.fn().mockResolvedValue(false);
        persist = vi.fn().mockResolvedValue(true);
        vi.stubGlobal("location", {protocol: "moz-extension:"});
        vi.stubGlobal("navigator", {storage: {persisted, persist}});
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("requests persistence when it is not granted yet", async () => {
        await expect(requestPersistentStorage()).resolves.toBe(true);
        expect(persist).toHaveBeenCalledTimes(1);
    });

    it("does not ask again once granted", async () => {
        persisted.mockResolvedValue(true);

        await expect(requestPersistentStorage()).resolves.toBe(true);
        expect(persist).not.toHaveBeenCalled();
    });

    it("resolves to false when the browser refuses or fails", async () => {
        persist.mockResolvedValueOnce(false);
        await expect(requestPersistentStorage()).resolves.toBe(false);

        persist.mockRejectedValueOnce(new Error("no"));
        await expect(requestPersistentStorage()).resolves.toBe(false);
    });

    it("does nothing outside an extension page, where it could prompt", async () => {
        vi.stubGlobal("location", {protocol: "http:"});

        await expect(requestPersistentStorage()).resolves.toBe(false);
        expect(persisted).not.toHaveBeenCalled();
        expect(persist).not.toHaveBeenCalled();
    });
});
