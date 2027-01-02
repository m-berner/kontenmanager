/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {createBatchOperationService} from "@/adapters/driven/database/batchOperations";
import {INDEXED_DB} from "@/domain/constants";
import type {BatchOperationDescriptor} from "@/domain/types";
import type {TransactionManagerContract} from "@/adapters/driven/database/transactionManager";

describe("BatchOperationService", () => {
    let service: ReturnType<typeof createBatchOperationService>;
    let transactionManagerMock: TransactionManagerContract;
    let txMock: Pick<IDBTransaction, "objectStore">;
    let storeMock: Pick<IDBObjectStore, "add" | "put" | "delete" | "clear">;

    type FakeRequest<T> = {
        // Keep the fake minimal and ergonomic for tests; the real IDBRequest
        // handlers take an Event argument, but we don't need that here.
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
        result: T;
        error: IDBRequest<T>["error"];
    };

    function createRequest<T>(result: T): FakeRequest<T> {
        return {onsuccess: null, onerror: null, result, error: null};
    }

    function asIdbRequest<T>(req: FakeRequest<T>): IDBRequest<T> {
        return req as unknown as IDBRequest<T>;
    }

    beforeEach(() => {
        storeMock = {
            add: vi.fn().mockImplementation(() => {
                const req = createRequest(null);
                setTimeout(() => {
                    if (req.onsuccess) req.onsuccess();
                }, 0);
                return asIdbRequest(req);
            }),
            put: vi.fn().mockImplementation(() => {
                const req = createRequest(null);
                setTimeout(() => {
                    if (req.onsuccess) req.onsuccess();
                }, 0);
                return asIdbRequest(req);
            }),
            delete: vi.fn().mockImplementation(() => {
                const req = createRequest(null);
                setTimeout(() => {
                    if (req.onsuccess) req.onsuccess();
                }, 0);
                return asIdbRequest(req);
            }),
            clear: vi.fn().mockImplementation(() => {
                const req = createRequest(null);
                setTimeout(() => {
                    if (req.onsuccess) req.onsuccess();
                }, 0);
                return asIdbRequest(req);
            })
        };

        txMock = {
            objectStore: vi.fn().mockReturnValue(storeMock)
        };

        transactionManagerMock = {
            execute: vi.fn().mockImplementation(async (_stores, _mode, operation) => {
                return operation(txMock as unknown as IDBTransaction);
            }),
            executeMultiple: vi.fn()
        } as unknown as TransactionManagerContract;

        service = createBatchOperationService(transactionManagerMock);
    });

    describe("executeAtomic", () => {
        it("should execute multiple operations in a single transaction", async () => {
            const descriptors: BatchOperationDescriptor[] = [
                {
                    storeName: INDEXED_DB.STORE.ACCOUNTS.NAME,
                    operations: [
                        {type: "add", data: {id: 1, name: "Account 1"}},
                        {type: "put", data: {id: 2, name: "Account 2"}}
                    ]
                }
            ];

            await service.executeAtomic(descriptors);

            expect(transactionManagerMock.execute).toHaveBeenCalled();
            expect(storeMock.add).toHaveBeenCalledWith({id: 1, name: "Account 1"});
            expect(storeMock.put).toHaveBeenCalledWith({id: 2, name: "Account 2"});
        });

        it("should throw an error if no operation is provided", async () => {
            await expect(service.executeAtomic([])).rejects.toThrow();
        });

        it("should throw an error for an invalid store name", async () => {
            const descriptors = [
                {storeName: "INVALID_STORE", operations: [{type: "add", data: {}}]}
            ] as unknown as BatchOperationDescriptor[];
            await expect(service.executeAtomic(descriptors)).rejects.toThrow();
        });
    });

    describe("BatchOperationBuilder", () => {
        it("should build and execute a batch of operations", async () => {
            const builder = service.createBuilder();
            const account = {id: 1, name: "Test"};

            builder
                .insert(INDEXED_DB.STORE.ACCOUNTS.NAME, account)
                .remove(INDEXED_DB.STORE.BOOKINGS.NAME, 123)
                .clear(INDEXED_DB.STORE.STOCKS.NAME);

            expect(builder.getOperationCount()).toBe(3);

            await builder.execute();

            expect(storeMock.add).toHaveBeenCalledWith(account);
            expect(storeMock.delete).toHaveBeenCalledWith(123);
            expect(storeMock.clear).toHaveBeenCalled();
        });

        it("keeps the order of several operations on one store", async () => {
            const builder = service.createBuilder();
            builder
                .clear(INDEXED_DB.STORE.ACCOUNTS.NAME)
                .insert(INDEXED_DB.STORE.ACCOUNTS.NAME, {id: 1})
                .update(INDEXED_DB.STORE.ACCOUNTS.NAME, {id: 1, name: "New"});

            await builder.execute();

            expect(storeMock.put).toHaveBeenCalledWith({id: 1, name: "New"});
            const order = [storeMock.clear, storeMock.add, storeMock.put]
                .map((fn) => vi.mocked(fn).mock.invocationCallOrder[0]);
            expect(order).toEqual([...order].sort((a, b) => a - b));
            expect(builder.getOperationCount()).toBe(0);
        });

        it.each([["", false], [" after a reset", true]])(
            "leaves an operation queued%s while it executes for the next run",
            async (_label, withReset) => {
                const builder = service.createBuilder();
                builder.insert(INDEXED_DB.STORE.ACCOUNTS.NAME, {id: 1});

                const running = builder.execute();
                if (withReset) builder.reset();
                builder.insert(INDEXED_DB.STORE.ACCOUNTS.NAME, {id: 2});
                await running;

                expect(vi.mocked(storeMock.add).mock.calls).toEqual([[{id: 1}]]);
                expect(builder.getOperationCount()).toBe(1);
                await builder.execute();
                expect(vi.mocked(storeMock.add).mock.calls).toEqual([[{id: 1}], [{id: 2}]]);
            }
        );

        it("should reset operations", () => {
            const builder = service.createBuilder();
            builder.insert(INDEXED_DB.STORE.ACCOUNTS.NAME, {});
            expect(builder.getOperationCount()).toBe(1);

            builder.reset();
            expect(builder.getOperationCount()).toBe(0);
        });
    });
});
