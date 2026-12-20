/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {ERROR_CATEGORY, INDEXED_DB} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {log} from "@/domain/utils/utils";

/**
 * Creates all required object stores and indices if they do not yet exist.
 * Idempotent: Safe to call during upgrades where stores might already exist.
 */
function createStores(db: IDBDatabase): void {
    // Accounts store
    if (!db.objectStoreNames.contains(INDEXED_DB.STORE.ACCOUNTS.NAME)) {
        const store = db.createObjectStore(INDEXED_DB.STORE.ACCOUNTS.NAME, {
            keyPath: INDEXED_DB.STORE.ACCOUNTS.FIELDS.ID,
            autoIncrement: true
        });
        store.createIndex(
            `${INDEXED_DB.STORE.ACCOUNTS.NAME}_uk1`,
            INDEXED_DB.STORE.ACCOUNTS.FIELDS.IBAN,
            {unique: true}
        );
    }

    // Booking store
    if (!db.objectStoreNames.contains(INDEXED_DB.STORE.BOOKINGS.NAME)) {
        const store = db.createObjectStore(INDEXED_DB.STORE.BOOKINGS.NAME, {
            keyPath: INDEXED_DB.STORE.BOOKINGS.FIELDS.ID,
            autoIncrement: true
        });
        store.createIndex(
            `${INDEXED_DB.STORE.BOOKINGS.NAME}_k1`,
            INDEXED_DB.STORE.BOOKINGS.FIELDS.BOOK_DATE,
            {unique: false}
        );
        store.createIndex(
            `${INDEXED_DB.STORE.BOOKINGS.NAME}_k2`,
            INDEXED_DB.STORE.BOOKINGS.FIELDS.BOOKING_TYPE_ID,
            {unique: false}
        );
        store.createIndex(
            `${INDEXED_DB.STORE.BOOKINGS.NAME}_k3`,
            INDEXED_DB.STORE.BOOKINGS.FIELDS.ACCOUNT_NUMBER_ID,
            {unique: false}
        );
        store.createIndex(
            `${INDEXED_DB.STORE.BOOKINGS.NAME}_k4`,
            INDEXED_DB.STORE.BOOKINGS.FIELDS.STOCK_ID,
            {unique: false}
        );
    }

    // Booking Types store
    if (!db.objectStoreNames.contains(INDEXED_DB.STORE.BOOKING_TYPES.NAME)) {
        const store = db.createObjectStore(INDEXED_DB.STORE.BOOKING_TYPES.NAME, {
            keyPath: INDEXED_DB.STORE.BOOKING_TYPES.FIELDS.ID,
            autoIncrement: true
        });
        store.createIndex(
            `${INDEXED_DB.STORE.BOOKING_TYPES.NAME}_k1`,
            INDEXED_DB.STORE.BOOKING_TYPES.FIELDS.ACCOUNT_NUMBER_ID,
            {unique: false}
        );
    }

    // Stocks store
    if (!db.objectStoreNames.contains(INDEXED_DB.STORE.STOCKS.NAME)) {
        const store = db.createObjectStore(INDEXED_DB.STORE.STOCKS.NAME, {
            keyPath: INDEXED_DB.STORE.STOCKS.FIELDS.ID,
            autoIncrement: true
        });
        store.createIndex(
            `${INDEXED_DB.STORE.STOCKS.NAME}_uk1`,
            INDEXED_DB.STORE.STOCKS.FIELDS.ISIN,
            {unique: false}
        );
        store.createIndex(
            `${INDEXED_DB.STORE.STOCKS.NAME}_uk2`,
            INDEXED_DB.STORE.STOCKS.FIELDS.SYMBOL,
            {unique: false}
        );
        store.createIndex(
            `${INDEXED_DB.STORE.STOCKS.NAME}_uk3`,
            [
                INDEXED_DB.STORE.STOCKS.FIELDS.ACCOUNT_NUMBER_ID,
                INDEXED_DB.STORE.STOCKS.FIELDS.ISIN
            ],
            {unique: true}
        );
        store.createIndex(
            `${INDEXED_DB.STORE.STOCKS.NAME}_uk4`,
            [
                INDEXED_DB.STORE.STOCKS.FIELDS.ACCOUNT_NUMBER_ID,
                INDEXED_DB.STORE.STOCKS.FIELDS.SYMBOL
            ],
            {unique: true}
        );
        store.createIndex(
            `${INDEXED_DB.STORE.STOCKS.NAME}_k1`,
            INDEXED_DB.STORE.STOCKS.FIELDS.FADE_OUT,
            {unique: false}
        );
        store.createIndex(
            `${INDEXED_DB.STORE.STOCKS.NAME}_k2`,
            INDEXED_DB.STORE.STOCKS.FIELDS.FIRST_PAGE,
            {unique: false}
        );
        store.createIndex(
            `${INDEXED_DB.STORE.STOCKS.NAME}_k3`,
            INDEXED_DB.STORE.STOCKS.FIELDS.ACCOUNT_NUMBER_ID,
            {unique: false}
        );
    }
}

/**
 * Handles IndexedDB `onupgradeneeded`: creates the object stores and indexes
 * of the current schema.
 *
 * There are no data migrations any more (removed 2026-12-20, with the import
 * of older backups): the app has two users, both on schema
 * `INDEXED_DB.CURRENT_VERSION`. A database at an older version is refused
 * rather than opened with rows in an old shape — throwing here aborts the
 * version-change transaction, so the open fails and the database is left
 * exactly as it was. A brand-new database has `oldVersion` 0.
 *
 * @param db - Opened database instance.
 * @param ev - Version change event providing old/new versions.
 * @throws {AppError} `SERVICES.DATABASE.OLDER_VERSION` when an existing database is older than
 *         `INDEXED_DB.MIN_SUPPORTED_VERSION`.
 */
export function setupDatabase(db: IDBDatabase, ev: IDBVersionChangeEvent): void {
    const oldVersion = ev.oldVersion;
    const newVersion = ev.newVersion || INDEXED_DB.CURRENT_VERSION;

    log(
        "SERVICE DATABASE migrator: upgrade",
        {oldVersion, newVersion},
        "info"
    );

    if (oldVersion > 0 && oldVersion < INDEXED_DB.MIN_SUPPORTED_VERSION) {
        log(
            "SERVICE DATABASE migrator: database too old; refusing to open",
            {oldVersion, minimum: INDEXED_DB.MIN_SUPPORTED_VERSION},
            "error"
        );
        // An AppError with its own code, not a plain Error: connectionManager
        // hands it on in place of the bare AbortError IndexedDB reports, so the
        // app can say why it cannot start instead of offering a Retry that can
        // never work.
        throw appError(
            ERROR_DEFINITIONS.SERVICES.DATABASE.OLDER_VERSION.CODE,
            ERROR_CATEGORY.DATABASE,
            false,
            {oldVersion, minimum: INDEXED_DB.MIN_SUPPORTED_VERSION}
        );
    }

    // Called unconditionally, not just for a brand-new database. createStores is
    // itself idempotent (every branch is guarded by objectStoreNames.contains),
    // and gating it on `oldVersion < 1` meant a database at version >= 1 that is
    // missing a store — e.g. after a partially failed earlier upgrade — could
    // never have it recreated, leaving every transaction naming that store to
    // fail for good.
    createStores(db);
}
