/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {IDBFactory, IDBKeyRange} from "fake-indexeddb";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createDatabaseAdapter} from "@/adapters/driven/database/databaseAdapter";
import {INDEXED_DB} from "@/domain/constants";
import {ERROR_DEFINITIONS} from "@/domain/errors";
import {validateBackup} from "@/domain/importExport/validator";
import type {BatchOperationDescriptor} from "@/domain/types";
import {makeAccountDb, makeBookingDb, makeBookingTypeDb, makeStockDb} from "@test/usecases";

/**
 * The guarantees that come from IndexedDB itself (unique indexes, rollback,
 * version changes), run against a real implementation. The other tests in this
 * folder use mocks, which cannot show whether any of these hold.
 */
describe("database on a real IndexedDB implementation", () => {
    const NAME = "test.db";
    const {ACCOUNTS, BOOKINGS, BOOKING_TYPES, STOCKS} = INDEXED_DB.STORE;
    let db: ReturnType<typeof createDatabaseAdapter>;

    /** Opens the database directly, bypassing the adapter. */
    function openRaw(version?: number, upgrade?: (_db: IDBDatabase) => void): Promise<IDBDatabase> {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(NAME, version);
            request.onupgradeneeded = () => upgrade?.(request.result);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    beforeEach(() => {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        db = createDatabaseAdapter(NAME);
    });

    afterEach(async () => {
        await db.disconnect();
        vi.unstubAllGlobals();
    });

    it("deletes the whole database, also one from a newer build", async () => {
        (await openRaw(INDEXED_DB.CURRENT_VERSION + 1, (raw) => raw.createObjectStore("newer"))).close();
        await expect(db.connect()).rejects.toMatchObject({code: ERROR_DEFINITIONS.SERVICES.DATABASE.NEWER_VERSION.CODE});

        await db.deleteDatabase();

        expect(await indexedDB.databases()).toEqual([]);
    });

    it("deletes the database it is connected to", async () => {
        await db.connect();
        await db.deleteDatabase();

        expect(db.isConnected()).toBe(false);
        expect(await indexedDB.databases()).toEqual([]);
    });

    it("reports a database that another connection keeps open", async () => {
        const other = await openRaw(1);

        await expect(db.deleteDatabase()).rejects.toMatchObject({code: ERROR_DEFINITIONS.SERVICES.DATABASE.DELETE.CODE});
        other.close();
    });

    /** Two accounts, each with a stock, a booking type and a booking. */
    async function seed(): Promise<void> {
        const add = (storeName: string, rows: unknown[]) => ({
            storeName, operations: rows.map((data) => ({type: "add", data}))
        }) as BatchOperationDescriptor;
        await db.atomicImport([
            add(ACCOUNTS.NAME, [
                makeAccountDb({cID: 1, cIban: "DE89370400440532013000"}),
                makeAccountDb({cID: 2, cIban: "DE02120300000000202051"})
            ]),
            add(STOCKS.NAME, [1, 2].map((id) =>
                makeStockDb({cID: id, cAccountNumberID: id, cISIN: "DE000BASF111", cSymbol: "BAS"}))),
            add(BOOKING_TYPES.NAME, [1, 2].map((id) => makeBookingTypeDb({cID: id, cAccountNumberID: id}))),
            add(BOOKINGS.NAME, [1, 2].map((id) =>
                makeBookingDb({cID: id, cAccountNumberID: id, cStockID: id, cBookingTypeID: id})))
        ]);
    }

    it("rejects a second account with the same IBAN, but allows several without one", async () => {
        await db.connect();
        await seed();
        const {accounts} = db.getAllRepositories();
        const {cID: _id, ...account} = makeAccountDb({cIban: "DE89370400440532013000"});

        await expect(accounts.save(account)).rejects.toThrow();
        await accounts.save({...account, cIban: ""});
        await accounts.save({...account, cIban: ""});

        expect(await accounts.findAll()).toHaveLength(4);
    });

    it("rejects a duplicate ISIN or symbol within one account only", async () => {
        await db.connect();
        await seed(); // both accounts already hold DE000BASF111 / BAS
        const {stocks} = db.getAllRepositories();
        const {cID: _id, ...stock} = makeStockDb({cAccountNumberID: 1, cISIN: "DE000BASF111", cSymbol: "NEW"});

        await expect(stocks.save(stock)).rejects.toThrow();
        await expect(stocks.save({...stock, cISIN: "DE0007164600", cSymbol: "BAS"})).rejects.toThrow();
        await stocks.save({...stock, cISIN: "DE0007164600"});

        expect(await stocks.findAll()).toHaveLength(3);
    });

    it("keeps the old data when an import fails halfway", async () => {
        await db.connect();
        await seed();
        const before = await db.getAllRecords();
        const duplicate = makeAccountDb({cID: 7});

        await expect(db.atomicImport([
            {storeName: BOOKINGS.NAME, operations: [{type: "clear"}]},
            {storeName: ACCOUNTS.NAME, operations: [
                {type: "clear"}, {type: "add", data: duplicate}, {type: "add", data: duplicate}
            ]}
        ])).rejects.toThrow();

        expect(await db.getAllRecords()).toEqual(before);
    });

    it("deletes an account with everything that belongs to it, and nothing else", async () => {
        await db.connect();
        await seed();

        await db.deleteAccountRecords(1);

        const left = await db.getAllRecords();
        for (const rows of [left.accountsDB, left.bookingsDB, left.bookingTypesDB, left.stocksDB]) {
            expect(rows.map((row) => row.cID)).toEqual([2]);
        }
    });

    it("refuses a database that is too old and leaves it as it was", async () => {
        const old = INDEXED_DB.MIN_SUPPORTED_VERSION - 1;
        (await openRaw(old, (raw) => raw.createObjectStore("legacy"))).close();

        await expect(db.connect()).rejects.toMatchObject({
            code: ERROR_DEFINITIONS.SERVICES.DATABASE.OLDER_VERSION.CODE
        });

        const raw = await openRaw();
        expect(raw.version).toBe(old);
        expect([...raw.objectStoreNames]).toEqual(["legacy"]);
        raw.close();
    });

    it("refuses a database from a newer version", async () => {
        (await openRaw(INDEXED_DB.CURRENT_VERSION + 1)).close();

        await expect(db.connect()).rejects.toMatchObject({
            code: ERROR_DEFINITIONS.SERVICES.DATABASE.NEWER_VERSION.CODE
        });
    });

    it("accepts a schema-30 backup, whose records are the same", () => {
        const backup = {sm: {cDBVersion: 30}, accounts: [], bookings: [], bookingTypes: [], stocks: []};

        expect(validateBackup(backup)).toMatchObject({isValid: true, version: 30});
    });

    // Exactly the indexes schema 30 had, as existing users have them.
    it("upgrades a schema-30 database, dropping only its unused indexes", async () => {
        const account = makeAccountDb({cID: 1});
        const stock = makeStockDb({cID: 5, cAccountNumberID: 1});
        const booking = makeBookingDb({cID: 9, cAccountNumberID: 1, cStockID: 5});
        const bookingType = makeBookingTypeDb({cID: 1, cAccountNumberID: 1});
        (await openRaw(30, (raw) => {
            const create = (name: string, row: unknown, indexes: [string, string | string[], boolean][]) => {
                const store = raw.createObjectStore(name, {keyPath: "cID", autoIncrement: true});
                for (const [suffix, keyPath, unique] of indexes) {
                    store.createIndex(`${name}_${suffix}`, keyPath, {unique});
                }
                store.add(row);
            };
            create("accounts", account, [["uk1", "cIban", true]]);
            create("bookings", booking, [
                ["k1", "cBookDate", false], ["k2", "cBookingTypeID", false],
                ["k3", "cAccountNumberID", false], ["k4", "cStockID", false]
            ]);
            create("bookingTypes", bookingType, [["k1", "cAccountNumberID", false]]);
            create("stocks", stock, [
                ["uk1", "cISIN", false], ["uk2", "cSymbol", false],
                ["uk3", ["cAccountNumberID", "cISIN"], true], ["uk4", ["cAccountNumberID", "cSymbol"], true],
                ["k1", "cFadeOut", false], ["k2", "cFirstPage", false], ["k3", "cAccountNumberID", false]
            ]);
        })).close();

        await db.connect();

        expect(await db.getAccountRecords(1)).toEqual({
            accountsDB: [account], bookingsDB: [booking], bookingTypesDB: [bookingType], stocksDB: [stock]
        });
        expect(await db.getAllRepositories().bookings.findByStock(5)).toEqual([booking]);
        const raw = await openRaw();
        const tx = raw.transaction(["bookings", "stocks"]);
        expect([...tx.objectStore("bookings").indexNames]).toEqual(["bookings_k3", "bookings_k4"]);
        expect([...tx.objectStore("stocks").indexNames]).toEqual(["stocks_k3", "stocks_uk3", "stocks_uk4"]);
        raw.close();
    });

    it("keeps every record across a version upgrade", async () => {
        await db.connect();
        await seed();
        const before = await db.getAllRecords();
        await db.disconnect();

        db = createDatabaseAdapter(NAME, INDEXED_DB.CURRENT_VERSION + 1);
        await db.connect();

        expect(await db.getAllRecords()).toEqual(before);
    });
});
