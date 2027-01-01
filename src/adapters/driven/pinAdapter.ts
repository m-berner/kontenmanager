/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Stores and checks the startup PIN (rules: `domain/startupPin.ts`).
 *
 * The PIN must never appear in a log or an error.
 */

import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {
    isPin,
    isStartupPin,
    MAX_PIN_WAIT_MS,
    type PinResult,
    type PinStatus,
    pinWaitMs,
    STARTUP_PIN_KEY,
    type StartupPin
} from "@/domain/startupPin";
import type {StorageValueType} from "@/domain/types";

import {fromBase64, toBase64} from "@/adapters/driven/base64";
import type {storageAdapter} from "@/adapters/driven/storageAdapter";

const SALT_BYTES = 16;
/** Another number would make every stored PIN wrong. */
const ITERATIONS = 100_000;

export type PinAdapter = ReturnType<typeof createPinAdapter>;

async function hashPin(pin: string, salt: string): Promise<string> {
    const material = await crypto.subtle.importKey(
        "raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]
    );
    const bits = await crypto.subtle.deriveBits(
        {name: "PBKDF2", hash: "SHA-256", salt: fromBase64(salt), iterations: ITERATIONS}, material, 256
    );
    return toBase64(new Uint8Array(bits));
}

export function createPinAdapter(deps: { storageAdapter: typeof storageAdapter }) {
    const storage = deps.storageAdapter();

    async function read(): Promise<unknown> {
        return (await storage.getStorage([STARTUP_PIN_KEY]) as Record<string, unknown>)[STARTUP_PIN_KEY];
    }

    async function write(record: StartupPin): Promise<void> {
        // The storage types cover `BROWSER_STORAGE` only, and the PIN is no setting.
        await storage.setStorage(STARTUP_PIN_KEY, record as unknown as StorageValueType);
    }

    async function writeNew(pin: string): Promise<void> {
        if (!isPin(pin)) {
            throw appError(ERROR_DEFINITIONS.STARTUP_PIN.FORMAT.CODE, ERROR_CATEGORY.VALIDATION, false);
        }
        const salt = toBase64(crypto.getRandomValues(new Uint8Array(SALT_BYTES)));
        await write({salt, hash: await hashPin(pin, salt), failures: 0, lockedUntil: 0});
    }

    /**
     * The remaining wait. One longer than the maximum comes from a clock that
     * was set back; it starts over from now, or it would last until the clock
     * has caught up.
     */
    async function remainingWait(record: StartupPin): Promise<number> {
        const waitMs = Math.max(0, record.lockedUntil - Date.now());
        if (waitMs <= MAX_PIN_WAIT_MS) return waitMs;
        await write({...record, lockedUntil: Date.now() + MAX_PIN_WAIT_MS});
        return MAX_PIN_WAIT_MS;
    }

    async function status(): Promise<PinStatus> {
        const record = await read();
        if (record === undefined) return {state: "none", waitMs: 0};
        if (!isStartupPin(record)) return {state: "damaged", waitMs: 0};
        return {state: "set", waitMs: await remainingWait(record)};
    }

    /** Whether `pin` is the stored PIN. A wrong one is counted; during a wait, none is checked. Without a stored PIN, any is right. */
    async function verify(pin: string): Promise<PinResult> {
        const record = await read();
        // Removed on the options page while the lock screen was open.
        if (record === undefined) return {ok: true, waitMs: 0};
        if (!isStartupPin(record)) return {ok: false, waitMs: 0};
        const waiting = await remainingWait(record);
        if (waiting > 0) return {ok: false, waitMs: waiting};

        // Counted before the result is known: a reload must not give a free attempt.
        const failures = record.failures + 1;
        const waitMs = pinWaitMs(failures);
        await write({...record, failures, lockedUntil: waitMs > 0 ? Date.now() + waitMs : 0});

        let hash: string | null = null;
        try {
            hash = await hashPin(pin, record.salt);
        } catch (err) {
            // A salt that is not base64: no PIN can match. Anything else is a real failure.
            if ((err as { name?: unknown } | null)?.name !== "InvalidCharacterError") throw err;
        }
        if (hash !== record.hash) return {ok: false, waitMs};

        await write({...record, failures: 0, lockedUntil: 0});
        return {ok: true, waitMs: 0};
    }

    /** @throws AppError if there is a PIN already: replacing it needs the current one */
    async function create(pin: string): Promise<void> {
        if (await read() !== undefined) {
            throw appError(ERROR_DEFINITIONS.STARTUP_PIN.EXISTS.CODE, ERROR_CATEGORY.VALIDATION, false);
        }
        await writeNew(pin);
    }

    /** Replaces the PIN if `current` is right. */
    async function change(current: string, next: string): Promise<PinResult> {
        const result = await verify(current);
        if (result.ok) await writeNew(next);
        return result;
    }

    /** Removes the PIN if `current` is right. */
    async function remove(current: string): Promise<PinResult> {
        const result = await verify(current);
        if (result.ok) await storage.removeStorage(STARTUP_PIN_KEY);
        return result;
    }

    return {status, verify, create, change, remove};
}
