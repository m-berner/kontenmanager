/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS, isAppError, serializeError} from "@/domain/errors";
import type {DatabaseConnection, DatabaseMigratorContract} from "@/domain/types";
import {log} from "@/domain/utils/utils";

/**
 * Creates a database connection manager instance.
 */
export function createDatabaseConnectionManager(
    dbName: string,
    version: number,
    migrator: DatabaseMigratorContract
): DatabaseConnection {
    let db: IDBDatabase | undefined;
    let connectingPromise: Promise<void> | undefined;
    let versionChangeHandler: (() => void) | undefined;
    let connectionLostHandler: (() => void) | undefined;

    function resetConnection(): void {
        db = undefined;
    }

    function setupEventHandlers(database: IDBDatabase): void {
        database.onversionchange = () => {
            log(
                "DATABASE connection: version change detected",
                null,
                "warn"
            );
            database.close();
            resetConnection();

            if (versionChangeHandler) {
                versionChangeHandler();
            } else {
                // Default behavior: reload page
                window.location.reload();
            }
        };

        database.onclose = () => {
            // Not fired for our own `close()`: the browser dropped the
            // connection, e.g. after a storage error or cleared site data.
            log("DATABASE connection: closed", null, "warn");
            resetConnection();
            void reconnect();
        };
    }

    /**
     * Reopens a connection the browser closed. Only an existing database is
     * reopened: if it was deleted, opening it would create an empty one, and
     * the next save would go there while the screen still shows the old data.
     */
    async function reconnect(): Promise<void> {
        try {
            await open(true);
        } catch (err) {
            log("DATABASE connection: reconnecting failed", serializeError(err), "error");
            connectionLostHandler?.();
        }
    }

    function handleConnectionSuccess(database: IDBDatabase): void {
        db = database;
        setupEventHandlers(database);
    }

    function handleConnectionError(): void {
        resetConnection();
    }

    /**
     * Establishes connection to IndexedDB.
     * Concurrent calls while a connection attempt is in progress share the same
     * Promise, preventing duplicate IDBDatabase handles from being opened.
     */
    function connect(): Promise<void> {
        return open(false);
    }

    /**
     * @param mustExist - Fail instead of creating the database when it is missing.
     */
    function open(mustExist: boolean): Promise<void> {
        if (db) {
            // `info`, not `warn`: re-entrant `connect()` is the ordinary case.
            // `appAdapter.initializeDatabase` calls it on every initialization, including `AppIndex`'s
            // retry button.
            log("DATABASE connection: already connected", null, "info");
            return Promise.resolve();
        }

        if (connectingPromise) {
            return connectingPromise;
        }

        connectingPromise = new Promise<void>((resolve, reject) => {
            const request = indexedDB.open(dbName, version);
            // Once onblocked fires we've already rejected this attempt, but
            // the IDBOpenDBRequest can still fire onsuccess/onupgradeneeded
            // later (per spec) once the blocking connection closes. Without
            // this guard that stale callback would silently adopt/overwrite
            // `db` behind a caller's retry, racing two live connections.
            let abandoned = false;
            // An AppError the migrator threw in onupgradeneeded (a database
            // too old to open). Throwing there aborts the version-change
            // transaction, but IndexedDB then reports only a bare AbortError
            // in onerror, so the reason is kept here and rejected with instead.
            let upgradeError: unknown = null;

            request.onerror = () => {
                handleConnectionError();
                if (isAppError(upgradeError)) {
                    reject(upgradeError);
                    return;
                }
                // A VersionError gets its own code: the generic one led to a
                // Retry button that can never work after a downgrade.
                const newerVersion = request.error?.name === "VersionError";
                reject(
                    appError(
                        newerVersion
                            ? ERROR_DEFINITIONS.SERVICES.DATABASE.NEWER_VERSION.CODE
                            : ERROR_DEFINITIONS.SERVICES.DATABASE.A.CODE,
                        ERROR_CATEGORY.DATABASE,
                        false,
                        {dbName, version}
                    )
                );
            };

            request.onsuccess = () => {
                if (abandoned) {
                    request.result.close();
                    return;
                }
                handleConnectionSuccess(request.result);
                log("DATABASE connection: connected successfully", {
                    dbName,
                    version
                });
                resolve();
            };

            request.onupgradeneeded = (ev: IDBVersionChangeEvent) => {
                // Must run even if this attempt was already abandoned: the
                // versionchange transaction commits regardless (IndexedDB has
                // no implicit abort), so skipping setupDatabase here would
                // silently persist the version bump without ever applying the
                // schema changes it's supposed to gate. onsuccess (below)
                // still refuses to adopt the resulting connection.
                log("DATABASE connection: upgrading", {
                    oldVersion: ev.oldVersion,
                    newVersion: ev.newVersion
                });
                try {
                    if (mustExist && ev.oldVersion === 0) {
                        throw appError(
                            ERROR_DEFINITIONS.SERVICES.DATABASE.A.CODE,
                            ERROR_CATEGORY.DATABASE,
                            false,
                            {dbName, reason: "The database no longer exists"}
                        );
                    }
                    migrator.setupDatabase(request.result, ev);
                } catch (err) {
                    upgradeError = err;
                    // Rethrown: the exception is what aborts the transaction.
                    throw err;
                }
            };

            request.onblocked = () => {
                abandoned = true;
                log(
                    "DATABASE connection: blocked by another open connection",
                    {dbName, version},
                    "error"
                );
                handleConnectionError();
                reject(
                    appError(
                        ERROR_DEFINITIONS.SERVICES.DATABASE.G.CODE,
                        ERROR_CATEGORY.DATABASE,
                        false,
                        {dbName, version}
                    )
                );
            };
        }).finally(() => {
            connectingPromise = undefined;
        });

        return connectingPromise;
    }

    /**
     * Closes database connection. Only `deleteDatabase` needs this: otherwise
     * the browser closes the connection when the page goes away (see
     * AppIndex.vue on why `beforeunload` is the wrong place for it).
     */
    async function disconnect(): Promise<void> {
        // Wait for an in-flight connect() to settle first. `db` is undefined while a connection
        // attempt is pending; returning early here would let its onsuccess adopt the connection after
        // the manager was asked to disconnect.
        if (connectingPromise) {
            await connectingPromise.catch(() => undefined);
        }

        if (!db) return;

        try {
            db.close();
            log("DATABASE connection: disconnected");
        } catch (err) {
            log("DATABASE connection: disconnect error", err, "error");
        } finally {
            resetConnection();
        }
    }

    /**
     * Deletes the whole database. Never opens it, so this also works for one
     * that this build cannot open.
     */
    async function deleteDatabase(): Promise<void> {
        await disconnect();
        await new Promise<void>((resolve, reject) => {
            const fail = (reason: string): void => reject(appError(
                ERROR_DEFINITIONS.SERVICES.DATABASE.DELETE.CODE,
                ERROR_CATEGORY.DATABASE,
                false,
                {dbName, reason}
            ));
            const request = indexedDB.deleteDatabase(dbName);
            request.onsuccess = () => resolve();
            request.onerror = () => fail(request.error?.name ?? "unknown");
            request.onblocked = () => fail("blocked by another open connection");
        });
        log("DATABASE connection: database deleted", {dbName}, "warn");
    }

    /**
     * Checks if the database is connected
     */
    function isConnected(): boolean {
        return !!db;
    }

    /**
     * Gets database instance
     * @throws {@link AppError} if not connected
     */
    function getDatabase(): IDBDatabase {
        if (!db) {
            throw appError(
                ERROR_DEFINITIONS.SERVICES.DATABASE.BASE.I.CODE,
                ERROR_CATEGORY.DATABASE,
                false
            );
        }
        return db;
    }

    /**
     * Registers version change handler
     */
    function onVersionChange(handler: () => void): void {
        versionChangeHandler = handler;
    }

    /**
     * Registers the handler for a connection the browser closed and that could
     * not be reopened. Nothing can be saved from then on.
     */
    function onConnectionLost(handler: () => void): void {
        connectionLostHandler = handler;
    }

    return {
        connect,
        disconnect,
        deleteDatabase,
        isConnected,
        getDatabase,
        onVersionChange,
        onConnectionLost
    };
}