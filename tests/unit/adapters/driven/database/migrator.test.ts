/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {setupDatabase} from "@/adapters/driven/database/migrator";
import {INDEXED_DB} from "@/domain/constants";
import {ERROR_DEFINITIONS} from "@/domain/errors";

function createFakeDb(existingStores: string[] = []) {
    const created = new Set<string>(existingStores);
    const storeMocks = new Map<string, any>();

    const db: any = {
        objectStoreNames: {
            contains: (name: string) => created.has(name)
        },
        createObjectStore: vi.fn((name: string) => {
            created.add(name);
            const store = {
                createIndex: vi.fn(),
                indexNames: {contains: vi.fn().mockReturnValue(false)}
            };
            storeMocks.set(name, store);
            return store;
        })
    };

    return {db, storeMocks};
}

describe("migrator: setupDatabase", () => {
    it("creates all four object stores with their indexes on a fresh database", () => {
        const {db} = createFakeDb();
        const ev = {
            oldVersion: 0,
            newVersion: INDEXED_DB.CURRENT_VERSION
        } as unknown as IDBVersionChangeEvent;

        setupDatabase(db as IDBDatabase, ev);

        expect(db.createObjectStore).toHaveBeenCalledWith(
            INDEXED_DB.STORE.ACCOUNTS.NAME,
            expect.objectContaining({keyPath: "cID", autoIncrement: true})
        );
        expect(db.createObjectStore).toHaveBeenCalledWith(
            INDEXED_DB.STORE.BOOKINGS.NAME,
            expect.objectContaining({keyPath: "cID", autoIncrement: true})
        );
        expect(db.createObjectStore).toHaveBeenCalledWith(
            INDEXED_DB.STORE.BOOKING_TYPES.NAME,
            expect.objectContaining({keyPath: "cID", autoIncrement: true})
        );
        expect(db.createObjectStore).toHaveBeenCalledWith(
            INDEXED_DB.STORE.STOCKS.NAME,
            expect.objectContaining({keyPath: "cID", autoIncrement: true})
        );
    });

    it("does not recreate stores that already exist (idempotent upgrade)", () => {
        const {db} = createFakeDb([
            INDEXED_DB.STORE.ACCOUNTS.NAME,
            INDEXED_DB.STORE.BOOKINGS.NAME,
            INDEXED_DB.STORE.BOOKING_TYPES.NAME,
            INDEXED_DB.STORE.STOCKS.NAME
        ]);
        const ev = {
            oldVersion: 0,
            newVersion: INDEXED_DB.CURRENT_VERSION
        } as unknown as IDBVersionChangeEvent;

        setupDatabase(db as IDBDatabase, ev);

        expect(db.createObjectStore).not.toHaveBeenCalled();
    });

    it("does not recreate existing stores when upgrading an already-initialized database", () => {
        const {db} = createFakeDb([
            INDEXED_DB.STORE.ACCOUNTS.NAME,
            INDEXED_DB.STORE.BOOKINGS.NAME,
            INDEXED_DB.STORE.BOOKING_TYPES.NAME,
            INDEXED_DB.STORE.STOCKS.NAME
        ]);
        const ev = {
            oldVersion: INDEXED_DB.CURRENT_VERSION,
            newVersion: INDEXED_DB.CURRENT_VERSION + 1
        } as unknown as IDBVersionChangeEvent;

        setupDatabase(db as IDBDatabase, ev);

        expect(db.createObjectStore).not.toHaveBeenCalled();
    });

    // createStores used to be gated on `oldVersion < 1`, so a database at any
    // later version that was missing a store — e.g. after a partially failed
    // earlier upgrade — could never have it recreated, and every transaction
    // naming that store failed for good. It is idempotent (each branch checks
    // objectStoreNames.contains), so it now runs on every upgrade.
    it("recreates a missing store even when upgrading from a later version", () => {
        // A current database that has lost its stocks store.
        const {db} = createFakeDb([
            INDEXED_DB.STORE.ACCOUNTS.NAME,
            INDEXED_DB.STORE.BOOKINGS.NAME,
            INDEXED_DB.STORE.BOOKING_TYPES.NAME
        ]);
        const ev = {
            oldVersion: INDEXED_DB.CURRENT_VERSION,
            newVersion: INDEXED_DB.CURRENT_VERSION + 1
        } as unknown as IDBVersionChangeEvent;

        setupDatabase(db as IDBDatabase, ev);

        expect(db.createObjectStore).toHaveBeenCalledWith(
            INDEXED_DB.STORE.STOCKS.NAME,
            {keyPath: INDEXED_DB.STORE.STOCKS.FIELDS.ID, autoIncrement: true}
        );
        // ...and only the missing one.
        expect(db.createObjectStore).toHaveBeenCalledTimes(1);
    });


    // No data migrations exist any more (2026-12-20): an existing database
    // older than the minimum is refused, and throwing aborts the
    // version-change transaction, so it is left exactly as it was.
    it.each([1, 27, INDEXED_DB.MIN_SUPPORTED_VERSION - 1])(
        "refuses an existing database at version %i and creates nothing",
        (oldVersion) => {
            const {db} = createFakeDb([INDEXED_DB.STORE.ACCOUNTS.NAME]);
            const ev = {
                oldVersion,
                newVersion: INDEXED_DB.CURRENT_VERSION
            } as unknown as IDBVersionChangeEvent;

            let thrown: unknown;
            try {
                setupDatabase(db as IDBDatabase, ev);
            } catch (err) {
                thrown = err;
            }
            // Its own code, so the app can explain instead of offering a Retry.
            expect(thrown).toMatchObject({
                code: ERROR_DEFINITIONS.SERVICES.DATABASE.OLDER_VERSION.CODE,
                context: {oldVersion, minimum: INDEXED_DB.MIN_SUPPORTED_VERSION}
            });
            expect(db.createObjectStore).not.toHaveBeenCalled();
        }
    );
});
