/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The rules of the startup PIN: a screen lock for the app, not encryption.
 *
 * Whoever can read the browser profile can read the database without the PIN,
 * and there are only 10,000 PINs to try. Storing and checking the PIN is in
 * `adapters/driven/pinAdapter.ts`.
 */

/**
 * The key in `browser.storage.local`; absent means that there is no PIN.
 *
 * Not in `BROWSER_STORAGE`, because it is no setting: it has no default to
 * install, and it must not reach the settings store or a backup.
 */
export const STARTUP_PIN_KEY = "sStartupPin";

export const PIN_LENGTH = 4;

/** Wrong PINs in a row before the first wait. */
export const MAX_PIN_FAILURES = 5;
const FIRST_WAIT_MS = 30_000;
export const MAX_PIN_WAIT_MS = 15 * 60_000;

/** What is stored under {@link STARTUP_PIN_KEY}. */
export type StartupPin = {
    /** Base64. */
    salt: string;
    /** Base64. Keeps the PIN from being readable, not from being guessed. */
    hash: string;
    /** Wrong PINs in a row. */
    failures: number;
    /** No PIN is checked before this time (epoch ms); 0 for no wait. */
    lockedUntil: number;
};

/** `damaged`: something is stored that no PIN can match. It still locks the app. */
export type PinStatus = { state: "none" | "set" | "damaged"; waitMs: number };

/** `waitMs` is the time until the next PIN is checked. */
export type PinResult = { ok: boolean; waitMs: number };

/** Whether `value` is a PIN. A string, so that "0042" keeps its zeros. */
export function isPin(value: unknown): value is string {
    return typeof value === "string" && /^[0-9]{4}$/.test(value);
}

/** Whether a stored value can be checked against. */
export function isStartupPin(value: unknown): value is StartupPin {
    if (!value || typeof value !== "object") return false;
    const {salt, hash, failures, lockedUntil} = value as Record<string, unknown>;
    return typeof salt === "string" && salt !== "" &&
        typeof hash === "string" && hash !== "" &&
        Number.isInteger(failures) && (failures as number) >= 0 &&
        Number.isFinite(lockedUntil) && (lockedUntil as number) >= 0;
}

/** The wait after this many wrong PINs in a row: 30 seconds after the fifth, then doubled each time. */
export function pinWaitMs(failures: number): number {
    if (failures < MAX_PIN_FAILURES) return 0;
    return Math.min(FIRST_WAIT_MS * 2 ** (failures - MAX_PIN_FAILURES), MAX_PIN_WAIT_MS);
}

/** A wait as minutes and seconds, e.g. "0:30". Rounded up, so it never shows 0:00 while waiting. */
export function formatPinWait(ms: number): string {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
