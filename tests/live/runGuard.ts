/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Refuses `npm run test:live` when the last run started less than 30 minutes
 * ago.
 *
 * On 2026-12-20 about six runs within minutes made wallstreet-online's bot
 * protection (Myra) challenge the whole connection, and the installed
 * extension shares that IP address, so the user's own quote refreshes failed
 * for a while afterward. The warning in the suite's header alone did not
 * stop that from happening.
 *
 * Runs as Vitest's `globalSetup`: once, in the main process, before any test
 * file is loaded and before setup.ts launches Firefox, so a refused run sends
 * no request at all. The start time is recorded only when a run is allowed,
 * and before any request goes out, because an aborted or failing run has
 * still hit the sites.
 *
 * The stamp lives under `node_modules/.cache/`, which git ignores and which
 * a fresh `npm ci` clears. Set `LIVE_FORCE=1` to skip the guard, e.g. to
 * re-run straight after fixing a provider (PowerShell:
 * `$env:LIVE_FORCE=1; npm run test:live`).
 */

import {mkdir, readFile, writeFile} from "node:fs/promises";
import {dirname, resolve} from "node:path";

export const MIN_INTERVAL_MS = 30 * 60 * 1000;

const STAMP_FILE = resolve(process.cwd(), "node_modules/.cache/kontenmanager-live/last-run");

/**
 * Minutes still to wait before the next run is allowed; 0 when it is allowed.
 * A missing, unreadable or future stamp (clock change) allows the run, so the
 * guard can never lock the suite out for good.
 */
export function minutesToWait(lastRunMs: number | undefined, nowMs: number): number {
    if (lastRunMs === undefined || !Number.isFinite(lastRunMs) || lastRunMs > nowMs) return 0;
    const remaining = lastRunMs + MIN_INTERVAL_MS - nowMs;
    return remaining > 0 ? Math.ceil(remaining / 60_000) : 0;
}

async function readLastRun(): Promise<number | undefined> {
    try {
        return Number((await readFile(STAMP_FILE, "utf8")).trim());
    } catch {
        return undefined;
    }
}

export default async function setup(): Promise<void> {
    const now = Date.now();
    if (process.env.LIVE_FORCE !== "1") {
        const wait = minutesToWait(await readLastRun(), now);
        if (wait > 0) {
            // Not thrown: Vitest would print it as an "Unhandled Error" with a code
            // excerpt, which looks like a crash. The exit code still says "not run".
            // eslint-disable-next-line no-console -- the message is this guard's output
            console.error(
                `Nothing is broken: test:live was not started, because its last run was less than ` +
                `30 minutes ago. Try again in ${wait} minute(s). Repeated runs can make the sites' bot ` +
                "protection block this connection, the installed extension included. " +
                "Set LIVE_FORCE=1 to run anyway."
            );
            process.exit(1);
        }
    }
    await mkdir(dirname(STAMP_FILE), {recursive: true});
    await writeFile(STAMP_FILE, String(now), "utf8");
}
