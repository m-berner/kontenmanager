/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {IDBFactory} from "fake-indexeddb";
import {beforeEach, describe, expect, it} from "vitest";
import {setupDatabase} from "@/adapters/driven/database/migrator";
import {INDEXED_DB} from "@/domain/constants";
import {ERROR_DEFINITIONS} from "@/domain/errors";

const {ACCOUNTS, BOOKINGS, BOOKING_TYPES, STOCKS} = INDEXED_DB.STORE;
const VERSION = INDEXED_DB.CURRENT_VERSION;

describe("migrator: setupDatabase", () => {
    let factory: IDBFactory;

    beforeEach(() => {
        factory = new IDBFactory();
    });

    /** Opens the database, runs `upgrade` if the version requires it, and closes it. */
    function open<T>(
        version: number | undefined,
        upgrade: (_db: IDBDatabase, _ev: IDBVersionChangeEvent) => void,
        read: (_db: IDBDatabase) => T
    ): Promise<T> {
        return new Promise((resolve, reject) => {
            const request = factory.open("migrator.db", version);
            request.onupgradeneeded = (ev) => upgrade(request.result, ev);
            request.onsuccess = () => {
                const result = read(request.result);
                request.result.close();
                resolve(result);
            };
            request.onerror = () => reject(request.error);
        });
    }

    /** Every store with its indexes as `name: keyPath[ unique]`. */
    function describeSchema(db: IDBDatabase): Record<string, string[]> {
        const stores = Array.from(db.objectStoreNames);
        if (stores.length === 0) return {};
        const tx = db.transaction(stores, "readonly");
        return Object.fromEntries(stores.map((name) => {
            const store = tx.objectStore(name);
            return [name, Array.from(store.indexNames).map((indexName) => {
                const index = store.index(indexName);
                return `${indexName}: ${String(index.keyPath)}${index.unique ? " unique" : ""}`;
            })];
        }));
    }

    const current = () => open(VERSION, setupDatabase, describeSchema);

    it("creates all four stores with their indexes on a fresh database", async () => {
        const schema = await current();

        expect(Object.keys(schema).sort()).toEqual(
            [ACCOUNTS.NAME, BOOKINGS.NAME, BOOKING_TYPES.NAME, STOCKS.NAME].sort()
        );
        expect(schema[ACCOUNTS.NAME]).toEqual(["accounts_uk1: cIban unique"]);
        expect(schema[BOOKING_TYPES.NAME]).toEqual(["bookingTypes_k1: cAccountNumberID"]);
        expect(schema[BOOKINGS.NAME]).toEqual(expect.arrayContaining([
            "bookings_k3: cAccountNumberID", "bookings_k4: cStockID"
        ]));
        expect(schema[STOCKS.NAME]).toEqual(expect.arrayContaining([
            "stocks_k3: cAccountNumberID",
            "stocks_uk3: cAccountNumberID,cISIN unique",
            "stocks_uk4: cAccountNumberID,cSymbol unique"
        ]));
    });

    it("changes nothing in a database that already matches", async () => {
        const before = await current();

        expect(await open(VERSION + 1, setupDatabase, describeSchema)).toEqual(before);
    });

    // An index created only along with its store would be missing from every
    // existing database, which then reports the same version as a new one.
    it("adds missing, removes obsolete and corrects changed indexes in existing stores", async () => {
        const wanted = await current();
        await open(VERSION + 1, (_db, ev) => {
            const tx = (ev.target as IDBOpenDBRequest).transaction!;
            tx.objectStore(BOOKINGS.NAME).deleteIndex("bookings_k4");
            tx.objectStore(BOOKINGS.NAME).createIndex("bookings_old", "cDescription");
            tx.objectStore(ACCOUNTS.NAME).deleteIndex("accounts_uk1");
            tx.objectStore(ACCOUNTS.NAME).createIndex("accounts_uk1", "cIban", {unique: false});
        }, () => undefined);

        expect(await open(VERSION + 2, setupDatabase, describeSchema)).toEqual(wanted);
    });

    it("recreates a missing store when upgrading an existing database", async () => {
        const wanted = await current();
        await open(VERSION + 1, (db) => db.deleteObjectStore(STOCKS.NAME), () => undefined);

        expect(await open(VERSION + 2, setupDatabase, describeSchema)).toEqual(wanted);
    });

    // No data migrations exist any more (2026-12-20): an existing database
    // older than the minimum is refused, and throwing aborts the
    // version-change transaction, so it is left exactly as it was.
    it.each([1, 27, INDEXED_DB.MIN_SUPPORTED_VERSION - 1])(
        "refuses an existing database at version %i and creates nothing",
        async (oldVersion) => {
            await open(oldVersion, (db) => db.createObjectStore(ACCOUNTS.NAME), () => undefined);

            let thrown: unknown;
            await expect(open(VERSION, (db, ev) => {
                try {
                    setupDatabase(db, ev);
                } catch (err) {
                    thrown = err;
                    throw err;
                }
            }, () => undefined)).rejects.toThrow();

            // Its own code, so the app can explain instead of offering a Retry.
            expect(thrown).toMatchObject({
                code: ERROR_DEFINITIONS.SERVICES.DATABASE.OLDER_VERSION.CODE,
                context: {oldVersion, minimum: INDEXED_DB.MIN_SUPPORTED_VERSION}
            });
            const left = await open(undefined, () => undefined, (db) => ({
                version: db.version, schema: describeSchema(db)
            }));
            expect(left).toEqual({version: oldVersion, schema: {[ACCOUNTS.NAME]: []}});
        }
    );
});
