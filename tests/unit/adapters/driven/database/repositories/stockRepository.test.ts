/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {createStockRepository} from "@/adapters/driven/database/repositories/stockRepository";
import {INDEXED_DB} from "@/domain/constants";

describe("StockRepository", () => {
    let repository: any;
    let transactionManagerMock: any;
    let txMock: any;
    let storeMock: any;
    let indexMock: any;
    let requestMock: any;

    beforeEach(() => {
        requestMock = {
            onsuccess: null,
            onerror: null,
            result: null
        };

        indexMock = {
            getAll: vi.fn().mockReturnValue(requestMock),
            count: vi.fn().mockReturnValue(requestMock),
            openCursor: vi.fn().mockReturnValue(requestMock)
        };

        storeMock = {
            get: vi.fn().mockReturnValue(requestMock),
            getAll: vi.fn().mockReturnValue(requestMock),
            add: vi.fn().mockReturnValue(requestMock),
            put: vi.fn().mockReturnValue(requestMock),
            delete: vi.fn().mockReturnValue(requestMock),
            index: vi.fn().mockReturnValue(indexMock)
        };

        txMock = {
            objectStore: vi.fn().mockReturnValue(storeMock)
        };

        transactionManagerMock = {
            execute: vi.fn().mockImplementation((_stores, _mode, operation) => {
                return operation(txMock);
            })
        };

        repository = createStockRepository(transactionManagerMock);
    });

    it("should find stocks by account", async () => {
        const stocks = [{cID: 1, cAccountNumberID: 123, cISIN: "US123"}];
        requestMock.result = stocks;

        const promise = repository.findByAccount(123);
        requestMock.onsuccess();
        const result = await promise;

        expect(result).toEqual(stocks);
        expect(storeMock.index).toHaveBeenCalledWith(`${INDEXED_DB.STORE.STOCKS.NAME}_k3`);
        expect(indexMock.getAll).toHaveBeenCalledWith(123);
    });

    it("should delete stocks by account", async () => {
        vi.stubGlobal("IDBKeyRange", {
            only: vi.fn().mockImplementation((val) => `range-${val}`)
        });

        // `cursor.delete()` returns an IDBRequest and the cursor advances from
        // that request's own onsuccess — see baseRepository's deleteBy test.
        const deleteRequestMock: { onsuccess: (() => void) | null; onerror: (() => void) | null } = {
            onsuccess: null,
            onerror: null
        };
        const cursorMock = {
            delete: vi.fn(() => deleteRequestMock),
            continue: vi.fn()
        };

        const promise = repository.deleteByAccount(123);
        requestMock.result = cursorMock;
        if (requestMock.onsuccess) requestMock.onsuccess();

        expect(cursorMock.delete).toHaveBeenCalled();
        deleteRequestMock.onsuccess?.();
        expect(cursorMock.continue).toHaveBeenCalled();

        requestMock.result = null;
        if (requestMock.onsuccess) requestMock.onsuccess();

        await promise;
        expect(storeMock.index).toHaveBeenCalledWith(`${INDEXED_DB.STORE.STOCKS.NAME}_k3`);
        vi.unstubAllGlobals();
    });

    // Counts through IDBIndex.count(key) rather than materializing every row
    // via findByAccount().length, so the mock resolves a NUMBER here, not an
    // array. That distinction is the point of the change: the old form
    // deserialized every matching record only to read `.length` off it.
    it("should count stocks for an account without materializing the rows", async () => {
        requestMock.result = 3;

        const promise = repository.countByAccount(123);
        requestMock.onsuccess();
        const result = await promise;

        expect(result).toBe(3);
        expect(indexMock.count).toHaveBeenCalledWith(123);
        expect(indexMock.getAll).not.toHaveBeenCalled();
    });

    describe("updateDates", () => {
        // Each request settles on the next tick, after executeRequest has
        // attached its handlers — get() and put() run in sequence here.
        const settling = (result: unknown) => {
            const req: { onsuccess: (() => void) | null; onerror: (() => void) | null; result: unknown } =
                {onsuccess: null, onerror: null, result};
            setTimeout(() => req.onsuccess?.(), 0);
            return req;
        };
        const stored = {
            cID: 7, cCompany: "Edited Co", cISIN: "DE0007164600", cSymbol: "SAP",
            cFadeOut: 0, cFirstPage: 1, cURL: "", cMeetingDay: "2026-05-01",
            cQuarterDay: "2026-04-20", cAskDates: "2026-01-01", cAccountNumberID: 1
        };
        const dates = {cMeetingDay: "2027-05-01", cQuarterDay: "2027-02-10", cAskDates: "2026-12-25"};

        it("merges only the date columns into the row as stored, in one readwrite transaction", async () => {
            txMock.mode = "readwrite";
            storeMock.get.mockImplementation(() => settling({...stored}));
            storeMock.put.mockImplementation(() => settling(7));

            await expect(repository.updateDates(7, "DE0007164600", dates)).resolves.toBe(true);

            expect(transactionManagerMock.execute).toHaveBeenCalledTimes(1);
            expect(transactionManagerMock.execute.mock.calls[0][1]).toBe("readwrite");
            expect(storeMock.get).toHaveBeenCalledWith(7);
            expect(storeMock.put).toHaveBeenCalledWith(expect.objectContaining({
                ...dates, cCompany: "Edited Co", cFirstPage: 1
            }));
        });

        it("does not recreate a stock that was deleted meanwhile", async () => {
            txMock.mode = "readwrite";
            storeMock.get.mockImplementation(() => settling(undefined));

            await expect(repository.updateDates(7, "DE0007164600", dates)).resolves.toBe(false);
            expect(storeMock.put).not.toHaveBeenCalled();
            expect(storeMock.add).not.toHaveBeenCalled();
        });

        it("skips a row whose cID now belongs to another stock (an import reused the cID)", async () => {
            txMock.mode = "readwrite";
            storeMock.get.mockImplementation(() => settling({...stored, cISIN: "US0378331005", cCompany: "Other Co"}));

            await expect(repository.updateDates(7, "DE0007164600", dates)).resolves.toBe(false);
            expect(storeMock.put).not.toHaveBeenCalled();
        });
    });
});
