/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {ERROR_CATEGORY, INDEXED_DB} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {log} from "@/domain/utils/utils";

const {ACCOUNTS, BOOKINGS, BOOKING_TYPES, STOCKS} = INDEXED_DB.STORE;

type IndexDefinition = { name: string; keyPath: string | string[]; unique: boolean };

/**
 * Every store with its indexes: the one definition of the current schema.
 *
 * Changing an entry takes effect for existing databases only together with a
 * higher `INDEXED_DB.CURRENT_VERSION`. Making an index unique aborts the
 * upgrade, and so the start of the app, for a database holding duplicates.
 */
const SCHEMA: ReadonlyArray<{ store: string; keyPath: string; indexes: IndexDefinition[] }> = [
    {
        store: ACCOUNTS.NAME,
        keyPath: ACCOUNTS.FIELDS.ID,
        indexes: [
            {name: `${ACCOUNTS.NAME}_uk1`, keyPath: ACCOUNTS.FIELDS.IBAN, unique: true}
        ]
    },
    {
        store: BOOKINGS.NAME,
        keyPath: BOOKINGS.FIELDS.ID,
        indexes: [
            {name: `${BOOKINGS.NAME}_k1`, keyPath: BOOKINGS.FIELDS.BOOK_DATE, unique: false},
            {name: `${BOOKINGS.NAME}_k2`, keyPath: BOOKINGS.FIELDS.BOOKING_TYPE_ID, unique: false},
            {name: `${BOOKINGS.NAME}_k3`, keyPath: BOOKINGS.FIELDS.ACCOUNT_NUMBER_ID, unique: false},
            {name: `${BOOKINGS.NAME}_k4`, keyPath: BOOKINGS.FIELDS.STOCK_ID, unique: false}
        ]
    },
    {
        store: BOOKING_TYPES.NAME,
        keyPath: BOOKING_TYPES.FIELDS.ID,
        indexes: [
            {name: `${BOOKING_TYPES.NAME}_k1`, keyPath: BOOKING_TYPES.FIELDS.ACCOUNT_NUMBER_ID, unique: false}
        ]
    },
    {
        store: STOCKS.NAME,
        keyPath: STOCKS.FIELDS.ID,
        indexes: [
            {name: `${STOCKS.NAME}_uk1`, keyPath: STOCKS.FIELDS.ISIN, unique: false},
            {name: `${STOCKS.NAME}_uk2`, keyPath: STOCKS.FIELDS.SYMBOL, unique: false},
            {
                name: `${STOCKS.NAME}_uk3`,
                keyPath: [STOCKS.FIELDS.ACCOUNT_NUMBER_ID, STOCKS.FIELDS.ISIN],
                unique: true
            },
            {
                name: `${STOCKS.NAME}_uk4`,
                keyPath: [STOCKS.FIELDS.ACCOUNT_NUMBER_ID, STOCKS.FIELDS.SYMBOL],
                unique: true
            },
            {name: `${STOCKS.NAME}_k1`, keyPath: STOCKS.FIELDS.FADE_OUT, unique: false},
            {name: `${STOCKS.NAME}_k2`, keyPath: STOCKS.FIELDS.FIRST_PAGE, unique: false},
            {name: `${STOCKS.NAME}_k3`, keyPath: STOCKS.FIELDS.ACCOUNT_NUMBER_ID, unique: false}
        ]
    }
];

/** Whether the store's index of that name is defined exactly like `wanted`. */
function isUpToDate(store: IDBObjectStore, wanted: IndexDefinition): boolean {
    const index = store.index(wanted.name);
    return index.unique === wanted.unique && JSON.stringify(index.keyPath) === JSON.stringify(wanted.keyPath);
}

/**
 * Creates the missing stores, and gives every store exactly the indexes in
 * {@link SCHEMA}. Records are not touched.
 *
 * Existing stores are included: an index created only along with its store
 * would be missing from every existing database, although it then reports the
 * same version as a new one.
 */
function applySchema(db: IDBDatabase, tx: IDBTransaction): void {
    for (const {store: name, keyPath, indexes} of SCHEMA) {
        const store = db.objectStoreNames.contains(name)
            ? tx.objectStore(name)
            : db.createObjectStore(name, {keyPath, autoIncrement: true});

        for (const existing of Array.from(store.indexNames)) {
            const wanted = indexes.find((index) => index.name === existing);
            if (!wanted || !isUpToDate(store, wanted)) store.deleteIndex(existing);
        }
        for (const index of indexes) {
            if (!store.indexNames.contains(index.name)) {
                store.createIndex(index.name, index.keyPath, {unique: index.unique});
            }
        }
    }
}

/**
 * Handles IndexedDB `onupgradeneeded`: brings the object stores and indexes
 * to the current schema.
 *
 * Only the structure changes. There are no data migrations any more (removed 2026-12-20, with the import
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

    // On every upgrade, not just for a brand-new database: it also restores a
    // store an earlier version is missing, without which every transaction
    // naming that store would fail for good.
    const tx = (ev.target as IDBOpenDBRequest).transaction;
    if (!tx) {
        throw appError(ERROR_DEFINITIONS.SERVICES.DATABASE.A.CODE, ERROR_CATEGORY.DATABASE, false, {
            reason: "No version-change transaction"
        });
    }
    applySchema(db, tx);
}
