/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {serializeError} from "@/domain/errors";
import {log} from "@/domain/utils/utils";

/**
 * Asks the browser to keep this extension's storage when the disk runs low.
 *
 * Storage is "best effort" by default: the browser may evict it, and every
 * account, booking and stock lives only there. The manifest's
 * `unlimitedStorage` permission lets Firefox grant this without a prompt.
 *
 * Extension pages only: on an ordinary web page (the e2e harness serves the
 * app over http) the same call can open a permission prompt.
 *
 * Never throws; the app works without the grant.
 *
 * @returns Whether the storage is persistent now.
 */
export async function requestPersistentStorage(): Promise<boolean> {
    if (globalThis.location?.protocol !== "moz-extension:") return false;

    try {
        const storage = navigator.storage;
        const persistent = await storage.persisted() || await storage.persist();
        log("DATABASE storage: persistence", {persistent}, persistent ? "info" : "warn");
        return persistent;
    } catch (err) {
        log("DATABASE storage: requesting persistence failed", serializeError(err), "warn");
        return false;
    }
}
