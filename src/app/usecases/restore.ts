/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {ERROR_CATEGORY, INDEXED_DB} from "@/domain/constants";
import {appError} from "@/domain/errors";
import type {BatchOperationDescriptor, RecordsDbData} from "@/domain/types";

/** Writes several stores in one IndexedDB transaction (`databaseAdapter.atomicImport`). */
export type AtomicWritePort = {
    atomicImport: (_descriptors: BatchOperationDescriptor[]) => Promise<void>;
};

/**
 * The undo of a deletion that no longer fits the data: something it refers to
 * is gone, or its id or a unique value (IBAN, ISIN) has been taken since.
 */
export function undoConflict(context: Record<string, unknown>): Error {
    return appError("xx_undo_conflict", ERROR_CATEGORY.VALIDATION, true, context);
}

/**
 * Whether an IndexedDB failure is a key or unique-index collision. The name
 * sits at a different depth depending on where the transaction reported it
 * (the request's own error, or the abort that wraps it), so this looks a few
 * levels into `context`/`originalError`.
 */
function isConstraintError(err: unknown, depth = 0): boolean {
    if (depth > 4 || err === null || typeof err !== "object") return false;
    const record = err as { name?: unknown; context?: unknown; originalError?: unknown };
    if (record.name === "ConstraintError") return true;
    return isConstraintError(record.context, depth + 1) || isConstraintError(record.originalError, depth + 1);
}

/**
 * Puts deleted records back with their original ids, all in one transaction.
 *
 * Uses `add`, never `put`: `put` would silently overwrite whatever now holds
 * the id, while `add` fails on it and the transaction rolls back as a whole.
 * Keeping the ids is what keeps the references between the records (booking →
 * stock, booking type, account) intact without rewriting them.
 *
 * @throws `xx_undo_conflict` when an id or a unique value is already taken.
 */
export async function insertWithOriginalIds(deps: AtomicWritePort, data: Partial<RecordsDbData>): Promise<void> {
    const stores: Array<[string, unknown[] | undefined]> = [
        [INDEXED_DB.STORE.ACCOUNTS.NAME, data.accountsDB],
        [INDEXED_DB.STORE.BOOKING_TYPES.NAME, data.bookingTypesDB],
        [INDEXED_DB.STORE.STOCKS.NAME, data.stocksDB],
        [INDEXED_DB.STORE.BOOKINGS.NAME, data.bookingsDB]
    ];
    const descriptors = stores
        .filter(([, rows]) => rows !== undefined && rows.length > 0)
        .map(([storeName, rows]) => ({
            storeName,
            operations: rows!.map((row) => ({type: "add" as const, data: row}))
        })) as BatchOperationDescriptor[];
    if (descriptors.length === 0) return;

    try {
        await deps.atomicImport(descriptors);
    } catch (err) {
        if (isConstraintError(err)) throw undoConflict({reason: "constraint"});
        throw err;
    }
}
