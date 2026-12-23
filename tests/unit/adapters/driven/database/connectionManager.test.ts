/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {createDatabaseConnectionManager} from "@/adapters/driven/database/connectionManager";
import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import type {DatabaseMigratorContract} from "@/domain/types";

type FakeOpenRequest = {
    onsuccess: (() => void) | null;
    onerror: (() => void) | null;
    onupgradeneeded: ((_ev: IDBVersionChangeEvent) => void) | null;
    onblocked: (() => void) | null;
    result: FakeDb;
    error: DOMException | null;
};

type FakeDb = {
    close: ReturnType<typeof vi.fn>;
    onversionchange: (() => void) | null;
    onclose: (() => void) | null;
};

function createFakeDb(): FakeDb {
    return {
        close: vi.fn(),
        onversionchange: null,
        onclose: null
    };
}

function createFakeOpenRequest(db: FakeDb): FakeOpenRequest {
    return {
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
        result: db,
        error: null
    };
}

describe("DatabaseConnectionManager", () => {
    let openMock: ReturnType<typeof vi.fn>;
    let migrator: DatabaseMigratorContract;
    let fakeDb: FakeDb;
    let fakeRequest: FakeOpenRequest;

    beforeEach(() => {
        fakeDb = createFakeDb();
        fakeRequest = createFakeOpenRequest(fakeDb);
        openMock = vi.fn().mockReturnValue(fakeRequest);
        vi.stubGlobal("indexedDB", {open: openMock});
        migrator = {setupDatabase: vi.fn()};
    });

    it("connects successfully and exposes the connected database", async () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);

        const promise = manager.connect();
        fakeRequest.onsuccess?.();
        await promise;

        expect(manager.isConnected()).toBe(true);
        expect(manager.getDatabase()).toBe(fakeDb);
        expect(openMock).toHaveBeenCalledWith("db", 1);
    });

    it("shares one in-flight promise across concurrent connect() calls", async () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);

        const first = manager.connect();
        const second = manager.connect();
        fakeRequest.onsuccess?.();
        await Promise.all([first, second]);

        expect(openMock).toHaveBeenCalledTimes(1);
    });

    it("resolves immediately without reopening once already connected", async () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);
        const promise = manager.connect();
        fakeRequest.onsuccess?.();
        await promise;

        await manager.connect();

        expect(openMock).toHaveBeenCalledTimes(1);
    });

    it("rejects with an AppError on request error and resets connection state", async () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);

        const promise = manager.connect();
        fakeRequest.onerror?.();

        await expect(promise).rejects.toThrow();
        expect(manager.isConnected()).toBe(false);
    });

    // After a downgrade IndexedDB refuses the higher-version database. The
    // generic code led to a Retry button that can never work.
    it("rejects a VersionError with the dedicated newer-version code", async () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);

        const promise = manager.connect();
        fakeRequest.error = new DOMException("newer", "VersionError");
        fakeRequest.onerror?.();

        await expect(promise).rejects.toMatchObject({
            code: ERROR_DEFINITIONS.SERVICES.DATABASE.NEWER_VERSION.CODE
        });
    });

    // The migrator refuses a database older than the minimum by throwing in
    // onupgradeneeded; IndexedDB then reports only an AbortError in onerror.
    // The migrator's own error must reach the caller, not the generic code.
    it("rejects with the migrator's error when it refused the upgrade", async () => {
        const refusal = appError(
            ERROR_DEFINITIONS.SERVICES.DATABASE.OLDER_VERSION.CODE,
            ERROR_CATEGORY.DATABASE,
            false
        );
        migrator.setupDatabase = vi.fn(() => {
            throw refusal;
        });
        const manager = createDatabaseConnectionManager("db", 30, migrator);

        const promise = manager.connect();
        // Rethrown, since the exception is what aborts the version-change transaction.
        expect(() => fakeRequest.onupgradeneeded?.({oldVersion: 27, newVersion: 30} as IDBVersionChangeEvent))
            .toThrow(refusal);
        fakeRequest.error = new DOMException("aborted", "AbortError");
        fakeRequest.onerror?.();

        await expect(promise).rejects.toBe(refusal);
        expect(manager.isConnected()).toBe(false);
    });

    it("keeps the generic code when the upgrade failed with a non-AppError", async () => {
        migrator.setupDatabase = vi.fn(() => {
            throw new Error("createObjectStore failed");
        });
        const manager = createDatabaseConnectionManager("db", 30, migrator);

        const promise = manager.connect();
        expect(() => fakeRequest.onupgradeneeded?.({oldVersion: 0, newVersion: 30} as IDBVersionChangeEvent))
            .toThrow();
        fakeRequest.error = new DOMException("aborted", "AbortError");
        fakeRequest.onerror?.();

        await expect(promise).rejects.toMatchObject({code: ERROR_DEFINITIONS.SERVICES.DATABASE.A.CODE});
    });

    it("rejects on onblocked but still runs the migrator when onupgradeneeded fires afterward", async () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);

        const promise = manager.connect();
        fakeRequest.onblocked?.();
        await expect(promise).rejects.toThrow();

        fakeRequest.onupgradeneeded?.({oldVersion: 0, newVersion: 1} as IDBVersionChangeEvent);

        expect(migrator.setupDatabase).toHaveBeenCalledWith(
            fakeDb,
            expect.objectContaining({oldVersion: 0, newVersion: 1})
        );
    });

    it("closes and discards the database if onsuccess fires after the attempt was abandoned by onblocked", async () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);

        const promise = manager.connect();
        fakeRequest.onblocked?.();
        await expect(promise).rejects.toThrow();

        fakeRequest.onsuccess?.();

        expect(fakeDb.close).toHaveBeenCalled();
        expect(manager.isConnected()).toBe(false);
    });

    it("disconnect() closes the database and resets connection state", async () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);
        const promise = manager.connect();
        fakeRequest.onsuccess?.();
        await promise;

        await manager.disconnect();

        expect(fakeDb.close).toHaveBeenCalled();
        expect(manager.isConnected()).toBe(false);
    });

    it("disconnect() is a no-op when not connected", async () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);
        await manager.disconnect();
        expect(fakeDb.close).not.toHaveBeenCalled();
    });

    it("getDatabase() throws when not connected", () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);
        expect(() => manager.getDatabase()).toThrow();
    });

    it("onversionchange closes the db, resets state, and invokes the registered handler instead of reloading", async () => {
        const manager = createDatabaseConnectionManager("db", 1, migrator);
        const promise = manager.connect();
        fakeRequest.onsuccess?.();
        await promise;

        const handler = vi.fn();
        manager.onVersionChange(handler);

        fakeDb.onversionchange?.();

        expect(fakeDb.close).toHaveBeenCalled();
        expect(manager.isConnected()).toBe(false);
        expect(handler).toHaveBeenCalled();
    });

    describe("when the browser closes the connection", () => {
        async function connectThenClose() {
            const manager = createDatabaseConnectionManager("db", 1, migrator);
            const lost = vi.fn();
            manager.onConnectionLost(lost);
            const promise = manager.connect();
            fakeRequest.onsuccess?.();
            await promise;

            const reopenedDb = createFakeDb();
            const reopen = createFakeOpenRequest(reopenedDb);
            openMock.mockReturnValue(reopen);
            fakeDb.onclose?.();
            return {manager, lost, reopen, reopenedDb};
        }

        it("reopens it", async () => {
            const {manager, lost, reopen, reopenedDb} = await connectThenClose();
            expect(manager.isConnected()).toBe(false);
            expect(openMock).toHaveBeenCalledTimes(2);

            reopen.onsuccess?.();

            expect(manager.getDatabase()).toBe(reopenedDb);
            expect(lost).not.toHaveBeenCalled();
        });

        it("reports the connection as lost when reopening fails", async () => {
            const {manager, lost, reopen} = await connectThenClose();

            reopen.onerror?.();

            await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
            expect(manager.isConnected()).toBe(false);
        });

        // Otherwise saves would go to a new, empty database while the screen
        // still shows the old data.
        it("does not create a new database when the old one was deleted", async () => {
            const {lost, reopen} = await connectThenClose();

            expect(() => reopen.onupgradeneeded?.({oldVersion: 0, newVersion: 1} as IDBVersionChangeEvent))
                .toThrow();
            reopen.onerror?.();

            await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
            expect(migrator.setupDatabase).not.toHaveBeenCalled();
        });
    });
});