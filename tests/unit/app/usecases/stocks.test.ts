/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {BOOKING_TYPE_ROLE, DATE, INDEXED_DB} from "@/domain/constants";
import {addStockUsecase, removeStockUsecase, restoreStockUsecase, updateStockUsecase} from "@/app/usecases/stocks";
import {
    createRecordsPortMock,
    createRepositoriesPortMock,
    createRuntimePortMock,
    makeBookingDb,
    makeBookingTypeDb,
    makeStockDb
} from "@test/usecases";

describe("usecases/stocks", () => {
    it("addStockUsecase saves stock and adds it to records", async () => {
        const save = vi.fn().mockResolvedValue(5);
        const records = createRecordsPortMock();
        const runtime = createRuntimePortMock();
        const {cID: _cID, ...stockData} = makeStockDb({cAccountNumberID: 1});

        const res = await addStockUsecase(
            {
                repositories: createRepositoriesPortMock({stocks: {save}}),
                records,
                runtime,
                stocksPage: 3
            },
            {
                stockData
            }
        );

        expect(save).toHaveBeenCalled();
        expect(records.stocks.add).toHaveBeenCalledWith(expect.objectContaining({cID: 5}));
        expect(runtime.resetTeleport).toHaveBeenCalledTimes(1);
        expect(res).toEqual({id: 5, page: 3});
    });

    it("addStockUsecase throws on INVALID_ID", async () => {
        const save = vi.fn().mockResolvedValue(INDEXED_DB.INVALID_ID);
        const {cID: _cID, ...stockData} = makeStockDb({cAccountNumberID: 1});
        await expect(
            addStockUsecase(
                {
                    repositories: createRepositoriesPortMock({stocks: {save}}),
                    records: createRecordsPortMock(),
                    runtime: createRuntimePortMock(),
                    stocksPage: 1
                },
                {
                    stockData
                }
            )
        ).rejects.toThrow();
    });

    it("updateStockUsecase updates records, saves and resets teleport", async () => {
        const save = vi.fn().mockResolvedValue(1);
        const records = createRecordsPortMock();
        const runtime = createRuntimePortMock();

        await updateStockUsecase(
            {
                repositories: createRepositoriesPortMock({stocks: {save}}),
                records,
                runtime
            },
            {stock: makeStockDb({cID: 1})}
        );

        expect(records.stocks.update).toHaveBeenCalled();
        expect(save).toHaveBeenCalled();
        expect(runtime.resetTeleport).toHaveBeenCalled();
        expect(runtime.clearStocksPages).toHaveBeenCalledTimes(1);
    });

    // The depot value counts only companies that are shown.
    describe("updateStockUsecase hiding a company", () => {
        const update = async (cFadeOut: number, cCount: number) => {
            const save = vi.fn().mockResolvedValue(1);
            const records = createRecordsPortMock();
            const error = await updateStockUsecase(
                {
                    repositories: createRepositoriesPortMock({
                        stocks: {save},
                        bookings: {
                            findByStock: vi.fn().mockResolvedValue([makeBookingDb({cBookingTypeID: 1, cStockID: 5, cCount})])
                        },
                        bookingTypes: {
                            findByAccount: vi.fn().mockResolvedValue([makeBookingTypeDb({cID: 1, cRole: BOOKING_TYPE_ROLE.BUY})])
                        }
                    }),
                    records,
                    runtime: createRuntimePortMock()
                },
                {stock: makeStockDb({cID: 5, cFadeOut})}
            ).then(() => null, (err: unknown) => err);
            return {save, records, error};
        };

        it("refuses while shares are held, and writes nothing", async () => {
            const {save, records, error} = await update(1, 10);
            expect(error).toMatchObject({code: "xx_hide_held_stock"});
            expect(save).not.toHaveBeenCalled();
            expect(records.stocks.update).not.toHaveBeenCalled();
        });

        it.each([
            ["hides it without shares", 1, 0],
            ["treats less than 0.1 shares as none", 1, 0.05],
            ["saves a company that stays shown", 0, 10]
        ])("%s", async (_label, cFadeOut, count) => {
            const {save, error} = await update(cFadeOut, count);
            expect(error).toBeNull();
            expect(save).toHaveBeenCalledTimes(1);
        });
    });

    // L2: the dates belong to the security the ISIN names. Kept after an ISIN
    // correction, they stayed until they passed, and the 7-day cAskDates
    // throttle blocked fetching the new security's dates.
    describe("updateStockUsecase on an ISIN change", () => {
        const previous = {
            cID: 1,
            cISIN: "DE0007164600",
            cMeetingDay: "2027-05-05",
            cQuarterDay: "2027-04-20"
        };

        async function update(stock: ReturnType<typeof makeStockDb>) {
            const save = vi.fn().mockResolvedValue(1);
            const records = createRecordsPortMock();
            records.stocks.items = [previous];
            await updateStockUsecase(
                {repositories: createRepositoriesPortMock({stocks: {save}}), records, runtime: createRuntimePortMock()},
                {stock}
            );
            expect(records.stocks.update).toHaveBeenCalledWith(save.mock.calls[0][0]);
            return save.mock.calls[0][0];
        }

        it("resets the previous security's dates and the date throttle", async () => {
            const saved = await update(makeStockDb({
                ...previous,
                cISIN: "US0378331005",
                cAskDates: "2026-12-26"
            }));

            expect(saved).toMatchObject({
                cISIN: "US0378331005",
                cMeetingDay: DATE.ISO,
                cQuarterDay: DATE.ISO,
                cAskDates: DATE.ISO
            });
        });

        it("keeps a date the user entered in the same edit", async () => {
            const saved = await update(makeStockDb({
                ...previous,
                cISIN: "US0378331005",
                cMeetingDay: "2027-02-25",
                cAskDates: "2026-12-26"
            }));

            expect(saved).toMatchObject({cMeetingDay: "2027-02-25", cQuarterDay: DATE.ISO, cAskDates: DATE.ISO});
        });

        it("leaves the dates alone when the ISIN is unchanged", async () => {
            const saved = await update(makeStockDb({...previous, cAskDates: "2026-12-26"}));

            expect(saved).toMatchObject({
                cMeetingDay: "2027-05-05",
                cQuarterDay: "2027-04-20",
                cAskDates: "2026-12-26"
            });
        });
    });

    it.each([0, -1])(
        "addStockUsecase rejects a stock with no active account (cAccountNumberID %i)",
        async (accountId) => {
            const save = vi.fn().mockResolvedValue(5);
            const records = createRecordsPortMock();
            const {cID: _cID, ...stockData} = makeStockDb({cAccountNumberID: accountId});

            await expect(
                addStockUsecase(
                    {
                        repositories: createRepositoriesPortMock({stocks: {save}}),
                        records,
                        runtime: createRuntimePortMock(),
                        stocksPage: 1
                    },
                    {stockData}
                )
            ).rejects.toThrow();

            // Rejected before touching the database, so no orphaned record and
            // no in-memory record that the DB does not have.
            expect(save).not.toHaveBeenCalled();
            expect(records.stocks.add).not.toHaveBeenCalled();
        }
    );

    it("addStockUsecase invalidates the stocks page cache after a successful add", async () => {
        const runtime = createRuntimePortMock();
        const {cID: _cID, ...stockData} = makeStockDb({cAccountNumberID: 1});

        await addStockUsecase(
            {
                repositories: createRepositoriesPortMock({stocks: {save: vi.fn().mockResolvedValue(5)}}),
                records: createRecordsPortMock(),
                runtime,
                stocksPage: 2
            },
            {stockData}
        );

        expect(runtime.clearStocksPages).toHaveBeenCalledTimes(1);
    });

    it("removeStockUsecase deletes, updates records and invalidates the stocks page cache", async () => {
        const del = vi.fn().mockResolvedValue(undefined);
        const records = createRecordsPortMock();
        const runtime = createRuntimePortMock();

        const stored = {cID: 3, cAccountNumberID: 1, cISIN: "DE0007164600"};
        const findById = vi.fn().mockResolvedValue(stored);

        const res = await removeStockUsecase(
            {
                repositories: createRepositoriesPortMock({stocks: {delete: del, findById}}),
                records,
                runtime
            },
            {stockId: 3, canDelete: () => true}
        );

        // The stored row (no RAM-only m* fields), for the undo.
        expect(res).toEqual({status: "deleted", deleted: stored});
        expect(findById.mock.invocationCallOrder[0]).toBeLessThan(del.mock.invocationCallOrder[0]);
        expect(del).toHaveBeenCalledWith(3);
        expect(records.stocks.remove).toHaveBeenCalledWith(3);
        expect(runtime.resetTeleport).toHaveBeenCalled();
        expect(runtime.clearStocksPages).toHaveBeenCalledTimes(1);
    });

    // The invariant now lives in the usecase, injected the same way
    // `deleteBookingTypeUsecase` injects its own. It used to be enforced twice in
    // the ADAPTER layer (useMenu.deleteStock's hasBookings check and
    // portfolio.active's mDeleteable flag) and not at all here, so any second
    // call site reached the delete unprotected — and a booking left pointing at
    // a deleted stock passes the health check, passes the export, and is only
    // rejected on re-import: the app produced a database it could not restore
    // from its own backup.
    it("removeStockUsecase refuses and writes nothing when canDelete says no", async () => {
        const del = vi.fn().mockResolvedValue(undefined);
        const records = createRecordsPortMock();
        const runtime = createRuntimePortMock();

        const res = await removeStockUsecase(
            {
                repositories: createRepositoriesPortMock({stocks: {delete: del}}),
                records,
                runtime
            },
            {stockId: 3, canDelete: () => false}
        );

        expect(res).toEqual({status: "not_allowed"});
        expect(del).not.toHaveBeenCalled();
        expect(records.stocks.remove).not.toHaveBeenCalled();
        expect(runtime.resetTeleport).not.toHaveBeenCalled();
        expect(runtime.clearStocksPages).not.toHaveBeenCalled();
    });

    it("removeStockUsecase passes the stock id to the predicate", async () => {
        const canDelete = vi.fn().mockReturnValue(true);

        await removeStockUsecase(
            {
                repositories: createRepositoriesPortMock(),
                records: createRecordsPortMock(),
                runtime: createRuntimePortMock()
            },
            {stockId: 42, canDelete}
        );

        expect(canDelete).toHaveBeenCalledWith(42);
    });

    describe("restoreStockUsecase", () => {
        const stock = makeStockDb({cID: 3, cAccountNumberID: 1});

        function setup(accountIds: number[], activeAccountId = 1) {
            const atomicImport = vi.fn().mockResolvedValue(undefined);
            const records = createRecordsPortMock({accountIds});
            const runtime = createRuntimePortMock();
            return {
                atomicImport,
                records,
                runtime,
                deps: {
                    atomicImport,
                    records,
                    runtime,
                    repositories: createRepositoriesPortMock(),
                    settings: {activeAccountId}
                }
            };
        }

        it("re-adds the stock with its original id and puts it back into the store", async () => {
            const {deps, atomicImport, records, runtime} = setup([1]);

            await restoreStockUsecase(deps, {stock});

            expect(atomicImport).toHaveBeenCalledWith([
                {storeName: INDEXED_DB.STORE.STOCKS.NAME, operations: [{type: "add", data: stock}]}
            ]);
            expect(records.stocks.add).toHaveBeenCalledWith(stock);
            expect(runtime.clearStocksPages).toHaveBeenCalled();
        });

        it("restores into the database only when another account is active", async () => {
            const {deps, atomicImport, records} = setup([1, 2], 2);

            await restoreStockUsecase(deps, {stock});

            expect(atomicImport).toHaveBeenCalled();
            expect(records.stocks.add).not.toHaveBeenCalled();
        });

        it("refuses with xx_undo_conflict when the stock's account is gone", async () => {
            const {deps, atomicImport} = setup([2], 2);

            await expect(restoreStockUsecase(deps, {stock})).rejects.toMatchObject({code: "xx_undo_conflict"});
            expect(atomicImport).not.toHaveBeenCalled();
        });

        it("maps a taken ISIN (ConstraintError) to xx_undo_conflict and leaves the store alone", async () => {
            const {deps, atomicImport, records} = setup([1]);
            atomicImport.mockRejectedValue({name: "ConstraintError"});

            await expect(restoreStockUsecase(deps, {stock})).rejects.toMatchObject({code: "xx_undo_conflict"});
            expect(records.stocks.add).not.toHaveBeenCalled();
        });
    });
});
