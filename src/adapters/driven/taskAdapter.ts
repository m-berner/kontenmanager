/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";

/**
 * Checks connection and throws an error if disconnected.
 *
 * @param isConnected - Current connection status.
 * @param errorMessage - Message to include in the error.
 * @throws AppError if not connected.
 */
export function ensureConnected(isConnected: boolean, errorMessage = "Database is not connected"): void {
    if (!isConnected) {
        const err = appError(
            ERROR_DEFINITIONS.SERVICES.DATABASE.BASE.I.CODE,
            ERROR_CATEGORY.DATABASE,
            true,
            {errorMessage}
        );
        // Preserve the caller-provided message for UI/tests while keeping a stable code/category.
        err.message = errorMessage;
        throw err;
    }
}

export function createTaskAdapter() {
    return {
        ensureConnected
    };
}

export type TaskAdapter = ReturnType<typeof createTaskAdapter>;
