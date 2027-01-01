/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

import {createPinAdapter} from "@/adapters/driven/pinAdapter";
import {ERROR_DEFINITIONS} from "@/domain/errors";
import {STARTUP_PIN_KEY, type StartupPin} from "@/domain/startupPin";

const NOW = new Date(2027, 0, 1, 12).getTime();
const MINUTE = 60_000;

let data: Record<string, unknown>;
const storage = {
    getStorage: vi.fn(async () => ({...data})),
    setStorage: vi.fn(async (key: string, value: unknown) => void (data[key] = value)),
    removeStorage: vi.fn(async (key: string) => void delete data[key])
};
const pins = createPinAdapter({storageAdapter: () => storage} as never);
const stored = () => data[STARTUP_PIN_KEY] as StartupPin;
const fail = async (times: number) => {
    for (let i = 0; i < times; i++) await pins.verify("9999");
};

beforeEach(() => {
    data = {};
    vi.useFakeTimers({toFake: ["Date"], now: NOW});
});
afterEach(() => {
    vi.useRealTimers();
});

describe("pinAdapter", () => {
    it("creates a PIN that only the same digits match, and does not store it readable", async () => {
        expect(await pins.status()).toEqual({state: "none", waitMs: 0});
        await pins.create("0042");

        expect(await pins.status()).toEqual({state: "set", waitMs: 0});
        expect(JSON.stringify(data)).not.toContain("0042");
        expect(await pins.verify("0043")).toEqual({ok: false, waitMs: 0});
        expect(await pins.verify("0042")).toEqual({ok: true, waitMs: 0});
    });

    it("refuses an invalid PIN, and a second one without the first", async () => {
        await expect(pins.create("42")).rejects.toMatchObject({code: ERROR_DEFINITIONS.STARTUP_PIN.FORMAT.CODE});
        expect(data).toEqual({});

        await pins.create("0042");
        await expect(pins.create("1111")).rejects.toMatchObject({code: ERROR_DEFINITIONS.STARTUP_PIN.EXISTS.CODE});
        expect((await pins.verify("0042")).ok).toBe(true);
    });

    it("checks no PIN during the wait, not even the right one, and starts over after a right one", async () => {
        await pins.create("0042");
        await fail(4);
        expect(await pins.verify("9999")).toEqual({ok: false, waitMs: MINUTE / 2});

        vi.setSystemTime(NOW + 10_000);
        expect(await pins.verify("0042")).toEqual({ok: false, waitMs: 20_000});
        expect(await pins.status()).toEqual({state: "set", waitMs: 20_000});
        expect(stored().failures).toBe(5);

        vi.setSystemTime(NOW + MINUTE / 2);
        expect(await pins.verify("9999")).toEqual({ok: false, waitMs: MINUTE});
        vi.setSystemTime(NOW + 2 * MINUTE);
        expect((await pins.verify("0042")).ok).toBe(true);
        expect(stored()).toMatchObject({failures: 0, lockedUntil: 0});
    });

    it("counts an attempt before it says whether the PIN is right", async () => {
        await pins.create("0042");
        storage.setStorage.mockRejectedValueOnce(new Error("quota"));

        await expect(pins.verify("0042")).rejects.toThrow("quota");
    });

    it("waits 15 minutes at most after the clock was set back", async () => {
        await pins.create("0042");
        await fail(5);
        vi.setSystemTime(NOW - 24 * 60 * MINUTE);

        expect((await pins.status()).waitMs).toBe(15 * MINUTE);
        vi.setSystemTime(NOW - 24 * 60 * MINUTE + 15 * MINUTE);
        expect((await pins.verify("0042")).ok).toBe(true);
    });

    it.each([null, "x", {salt: "a"}])("stays locked with a damaged value (%j)", async (value) => {
        data[STARTUP_PIN_KEY] = value;

        expect((await pins.status()).state).toBe("damaged");
        expect((await pins.verify("0042")).ok).toBe(false);
    });

    it("matches no PIN if the salt is not base64", async () => {
        await pins.create("0042");
        data[STARTUP_PIN_KEY] = {...stored(), salt: "%%%"};

        expect((await pins.verify("0042")).ok).toBe(false);
    });

    it("lets a lock screen that is still open pass once the PIN was removed", async () => {
        await pins.create("0042");
        await pins.remove("0042");

        expect(await pins.verify("0042")).toEqual({ok: true, waitMs: 0});
        expect(data).toEqual({});
    });

    it("changes and removes the PIN only with the current one", async () => {
        await pins.create("0042");
        expect((await pins.change("1111", "2222")).ok).toBe(false);
        expect((await pins.remove("1111")).ok).toBe(false);
        expect(stored().failures).toBe(2);

        expect((await pins.change("0042", "2222")).ok).toBe(true);
        expect((await pins.verify("0042")).ok).toBe(false);
        expect((await pins.remove("2222")).ok).toBe(true);
        expect(data).toEqual({});
    });
});
