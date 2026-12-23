/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS, isAppError, isCausedBy, serializeError} from "@/domain/errors";
import type {AppError, DatabaseConnection, TransactionOptions} from "@/domain/types";
import {log} from "@/domain/utils/utils";

function waitForCompletion(
    tx: IDBTransaction,
    stores: string[],
    mode: IDBTransactionMode
): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        // The error event's target is the failed request, which carries the
        // cause. `tx.error` is still null while that event bubbles (it is set
        // only once the transaction aborts), so rejecting with it dropped the
        // cause from the TRANSACTION_FAILED error this becomes.
        tx.onerror = (event: Event) => reject((event?.target as IDBRequest | null)?.error ?? tx.error);
        tx.onabort = () => reject(
            appError(
                ERROR_DEFINITIONS.SERVICES.DATABASE.TRANSACTION_FAILED.CODE,
                ERROR_CATEGORY.DATABASE,
                true,
                {
                    stores,
                    mode,
                    reason: "Transaction aborted",
                    originalError: tx.error ? serializeError(tx.error) : undefined
                }
            )
        );
    });
}

function setupTimeout(
    tx: IDBTransaction,
    timeout: number,
    stores: string[]
): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
        log(
            "DATABASE transaction: timeout",
            {timeout, stores},
            "error"
        );
        try {
            tx.abort();
        } catch (err) {
            // May already be aborted
            void err;
        }
    }, timeout);
}

/** The `name` of the error IndexedDB reports when no storage space is left. */
const QUOTA_EXCEEDED = "QuotaExceededError";

function wrapTransactionError(
    err: unknown,
    stores: string[],
    mode: IDBTransactionMode,
    txError: DOMException | null = null
): AppError {
    // Its own, translated message: the user can free space, but "Transaction
    // failed" does not say so. `txError` is checked too, because a request
    // still pending when the browser aborts reports only an AbortError.
    if (isCausedBy(err, QUOTA_EXCEEDED) || isCausedBy(txError, QUOTA_EXCEEDED)) {
        return appError(
            "xx_db_storage_full",
            ERROR_CATEGORY.DATABASE,
            true,
            {stores, mode, originalError: serializeError(err)}
        );
    }

    if (isAppError(err)) {
        return err;
    }

    return appError(
        ERROR_DEFINITIONS.SERVICES.DATABASE.TRANSACTION_FAILED.CODE,
        ERROR_CATEGORY.DATABASE,
        true,
        {stores, mode, originalError: err}
    );
}

/**
 * Creates a transaction manager instance.
 */
export function createTransactionManager(connection: DatabaseConnection) {
    function ensureConnected(): void {
        if (!connection.isConnected()) {
            throw appError(
                ERROR_DEFINITIONS.SERVICES.DATABASE.BASE.I.CODE,
                ERROR_CATEGORY.DATABASE,
                false
            );
        }
    }

    /**
     * Executes an operation within a transaction
     *
     * @param storeNames - Store(s) to include in transaction
     * @param mode - Transaction mode (readonly/readwrite)
     * @param operation - Function to execute within transaction
     * @param options - Optional transaction configuration
     * @returns Result of the operation
     */
    async function execute<T>(
        storeNames: string | string[],
        mode: IDBTransactionMode,
        operation: (_tx: IDBTransaction) => Promise<T>,
        options: TransactionOptions = {}
    ): Promise<T> {
        const stores = Array.isArray(storeNames) ? storeNames : [storeNames];

        ensureConnected();

        // `transaction()` throws synchronously when the browser has already
        // force-closed the connection but `onclose` hasn't fired yet
        // (InvalidStateError), or for an unknown store (NotFoundError). It runs
        // before the try below, so without this the caller got a raw
        // DOMException instead of TRANSACTION_FAILED like every other failure.
        let tx: IDBTransaction;
        try {
            // Writes are strict: the browser's default reports a transaction
            // complete before the data is on disk, so a power failure could
            // lose a booking the app had already reported as saved.
            const db = connection.getDatabase();
            tx = mode === "readwrite"
                ? db.transaction(stores, mode, {durability: options.durability ?? "strict"})
                : db.transaction(stores, mode);
        } catch (err) {
            throw wrapTransactionError(err, stores, mode);
        }

        // Set up timeout if specified
        const timeoutHandle = options.timeout
            ? setupTimeout(tx, options.timeout, stores)
            : undefined;

        // Attach the completion handlers BEFORE running the operation. An
        // IndexedDB transaction auto-commits as soon as control returns to the
        // event loop with no pending requests, so if `operation` ever awaits a
        // non-IDB promise (a timer, a fetch) the transaction commits and fires
        // `oncomplete` first — and handlers attached afterwards would never run,
        // leaving the returned promise pending forever.
        const completion = waitForCompletion(tx, stores, mode);
        // The rejection is consumed below; this only stops it being reported as
        // unhandled in the window before `operation` finishes.
        completion.catch(() => undefined);

        try {
            options.onProgress?.({phase: "started"});

            options.onProgress?.({phase: "executing"});
            const result = await operation(tx);

            options.onProgress?.({phase: "completing"});
            await completion;

            options.onProgress?.({phase: "completed"});

            if (timeoutHandle) {
                clearTimeout(timeoutHandle);
            }

            return result;
        } catch (err) {
            if (timeoutHandle) {
                clearTimeout(timeoutHandle);
            }

            // Read before the abort below, which would be its own cause.
            const txError = tx.error;

            // Abort transaction on error
            try {
                tx.abort();
            } catch (abortErr) {
                // The transaction had already ended (or was committing). Only
                // a commit is worth an error: partial writes are then stored
                // despite the error path. One that aborted by itself (full
                // disk, timeout) wrote nothing.
                const committed = await completion.then(() => true, () => false);
                if (committed) {
                    log(
                        "DATABASE transaction: failed after its writes were committed",
                        {stores, mode, abortErr},
                        "error"
                    );
                }
            }

            throw wrapTransactionError(err, stores, mode, txError);
        }
    }

    /**
     * Executes multiple operations in a single transaction.
     *
     * **Test-only today.** Production code that needs several reads in one
     * transaction passes the same `tx` down instead (`databaseAdapter`'s
     * `Promise.all` of repository reads, which relies on each `findAll`/`findBy`
     * issuing its `IDBRequest` synchronously before its first `await`), and the
     * one place that needs several *writes* atomically goes through
     * `batchOperations.executeAtomic`. Kept as the sequential counterpart to
     * those two — note it awaits each operation in turn, so unlike the
     * `Promise.all` shape it is safe for operations that depend on one another,
     * which is exactly when it would be reached for.
     *
     * Documented rather than removed for the reason given on
     * `BatchOperationBuilder`.
     *
     * @param storeNames - Store(s) to include in transaction
     * @param mode - Transaction mode
     * @param operations - Array of operations to execute
     * @returns Array of results in the same order as operations
     */
    async function executeMultiple<T>(
        storeNames: string | string[],
        mode: IDBTransactionMode,
        operations: Array<(_tx: IDBTransaction) => Promise<T>>
    ): Promise<T[]> {
        return execute(storeNames, mode, async (tx) => {
            const results: T[] = [];

            for (const operation of operations) {
                const result = await operation(tx);
                results.push(result);
            }

            return results;
        });
    }

    return {
        execute,
        executeMultiple
    };
}

export type TransactionManagerContract = ReturnType<typeof createTransactionManager>;