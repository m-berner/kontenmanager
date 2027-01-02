/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {BOOKING_TYPE_ROLE, type BookingTypeRoleType, INDEXED_DB} from "@/domain/constants";
import type {BookingDb} from "@/domain/types";
import {
    addBookingUsecase,
    removeBookingUsecase,
    restoreBookingUsecase,
    updateBookingUsecase
} from "@/app/usecases/bookings";
import {
    createRecordsPortMock,
    createRepositoriesPortMock,
    createRuntimePortMock,
    makeBookingDb,
    makeBookingTypeDb,
    makeStockDb
} from "@test/usecases";

/** Repository overrides under which every booking type and stock exists. */
const existing = () => ({
    bookingTypes: {findById: vi.fn().mockResolvedValue(makeBookingTypeDb())},
    stocks: {findById: vi.fn().mockResolvedValue(makeStockDb())}
});

describe("usecases/bookings", () => {
    it("addBookingUsecase saves booking and adds it to records", async () => {
        const save = vi.fn().mockResolvedValue(7);
        const records = createRecordsPortMock();
        const runtime = createRuntimePortMock();
        const {cID: _cID, ...bookingData} = makeBookingDb({cAccountNumberID: 1});

        const res = await addBookingUsecase(
            {
                repositories: createRepositoriesPortMock({...existing(), bookings: {save}}),
                records,
                runtime
            },
            {
                bookingData
            }
        );

        expect(save).toHaveBeenCalled();
        expect(records.bookings.add).toHaveBeenCalledWith(expect.objectContaining({cID: 7}), true);
        expect(res).toEqual({id: 7});
    });

    it("addBookingUsecase invalidates the stocks page cache but leaves the dialog open", async () => {
        const runtime = createRuntimePortMock();
        const {cID: _cID, ...bookingData} = makeBookingDb({cAccountNumberID: 1});

        await addBookingUsecase(
            {
                repositories: createRepositoriesPortMock({...existing(), bookings: {save: vi.fn().mockResolvedValue(7)}}),
                records: createRecordsPortMock(),
                runtime
            },
            {bookingData}
        );

        expect(runtime.clearStocksPages).toHaveBeenCalledTimes(1);
        // Bookings are typically entered several at a time, so AddBooking.vue
        // keeps its dialog open and only clears the form.
        expect(runtime.resetTeleport).not.toHaveBeenCalled();
    });

    it("addBookingUsecase throws on INVALID_ID", async () => {
        const save = vi.fn().mockResolvedValue(INDEXED_DB.INVALID_ID);
        const {cID: _cID, ...bookingData} = makeBookingDb({cAccountNumberID: 1});
        await expect(
            addBookingUsecase(
                {
                    repositories: createRepositoriesPortMock({...existing(), bookings: {save}}),
                    records: createRecordsPortMock(),
                    runtime: createRuntimePortMock()
                },
                {
                    bookingData
                }
            )
        ).rejects.toThrow();
    });

    it("updateBookingUsecase updates records, saves and resets teleport", async () => {
        const save = vi.fn().mockResolvedValue(1);
        const records = createRecordsPortMock();
        const runtime = createRuntimePortMock();

        await updateBookingUsecase(
            {
                repositories: createRepositoriesPortMock({...existing(), bookings: {save}}),
                records,
                runtime
            },
            {booking: makeBookingDb({cID: 1})}
        );

        expect(records.bookings.update).toHaveBeenCalled();
        expect(save).toHaveBeenCalled();
        expect(runtime.resetTeleport).toHaveBeenCalled();
        expect(runtime.clearStocksPages).toHaveBeenCalledTimes(1);
    });

    it.each(["", "0024-06-01"])("add and update refuse the booking date %j", async (cBookDate) => {
        const save = vi.fn().mockResolvedValue(7);
        const deps = {
            repositories: createRepositoriesPortMock({...existing(), bookings: {save}}),
            records: createRecordsPortMock(),
            runtime: createRuntimePortMock()
        };
        const booking = {...makeBookingDb({cID: 1}), cBookDate};
        const {cID: _cID, ...bookingData} = booking;

        await expect(addBookingUsecase(deps, {bookingData})).rejects.toMatchObject({code: "xx_blank_book_date"});
        await expect(updateBookingUsecase(deps, {booking})).rejects.toMatchObject({code: "xx_blank_book_date"});
        expect(save).not.toHaveBeenCalled();
    });

    describe("the side of the amount", () => {
        const run = async (kind: "add" | "update", role: BookingTypeRoleType, amount: Partial<BookingDb>) => {
            const save = vi.fn().mockResolvedValue(7);
            const deps = {
                repositories: createRepositoriesPortMock({
                    ...existing(),
                    bookingTypes: {findById: vi.fn().mockResolvedValue(makeBookingTypeDb({cRole: role}))},
                    bookings: {save}
                }),
                records: createRecordsPortMock(),
                runtime: createRuntimePortMock()
            };
            const booking = makeBookingDb({cID: 1, ...amount});
            const {cID: _cID, ...bookingData} = booking;
            const error = await (kind === "add"
                ? addBookingUsecase(deps, {bookingData})
                : updateBookingUsecase(deps, {booking})).then(() => null, (err: unknown) => err);
            return {save, error};
        };

        it.each([
            ["add", BOOKING_TYPE_ROLE.BUY, {cCredit: 1000}],
            ["add", BOOKING_TYPE_ROLE.SELL, {cDebit: 1000}],
            ["update", BOOKING_TYPE_ROLE.BUY, {cCredit: 1000}],
            ["update", BOOKING_TYPE_ROLE.SELL, {cDebit: 1000}]
        ] as const)("%s refuses a %s with %j", async (kind, role, amount) => {
            const {save, error} = await run(kind, role, amount);

            expect(error).toMatchObject({code: "xx_wrong_amount_side"});
            expect(save).not.toHaveBeenCalled();
        });

        it.each([
            ["add", BOOKING_TYPE_ROLE.BUY, {cDebit: 1000}],
            ["add", BOOKING_TYPE_ROLE.BUY, {}],
            ["add", BOOKING_TYPE_ROLE.DIVIDEND, {cDebit: 5}],
            ["update", BOOKING_TYPE_ROLE.SELL, {cCredit: 1000}],
            ["update", BOOKING_TYPE_ROLE.OTHER, {cDebit: 5}]
        ] as const)("%s accepts a %s with %j", async (kind, role, amount) => {
            const {save, error} = await run(kind, role, amount);

            expect(error).toBeNull();
            expect(save).toHaveBeenCalledTimes(1);
        });
    });

    it("removeBookingUsecase deletes, updates records and invalidates the stocks page cache", async () => {
        const del = vi.fn().mockResolvedValue(undefined);
        const records = createRecordsPortMock();
        const runtime = createRuntimePortMock();

        await removeBookingUsecase(
            {
                repositories: createRepositoriesPortMock({bookings: {delete: del}}),
                records,
                runtime
            },
            {bookingId: 4}
        );

        expect(del).toHaveBeenCalledWith(4);
        expect(records.bookings.remove).toHaveBeenCalledWith(4);
        expect(runtime.resetTeleport).toHaveBeenCalled();
        expect(runtime.clearStocksPages).toHaveBeenCalledTimes(1);
    });

    // An orphaned booking (one whose account doesn't exist) is counted by
    // findExportConsistencyIssues, which makes exportDatabaseUsecase throw before
    // writing anything — so a single one blocks EVERY future export of the whole
    // database, with no UI able to remove it. addStockUsecase already guarded
    // against this; bookings did not.
    it.each([
        ["the no-active-account sentinel", -1],
        ["zero", 0],
        ["a non-integer", 1.5]
    ])("addBookingUsecase refuses to persist a booking whose account id is %s", async (_label, accountId) => {
        const save = vi.fn().mockResolvedValue(7);
        const records = createRecordsPortMock();
        const {cID: _cID, ...bookingData} = makeBookingDb({cAccountNumberID: accountId});

        await expect(
            addBookingUsecase(
                {
                    repositories: createRepositoriesPortMock({...existing(), bookings: {save}}),
                    records,
                    runtime: createRuntimePortMock()
                },
                {bookingData}
            )
        ).rejects.toThrow();

        // Nothing may reach the database or the in-memory store.
        expect(save).not.toHaveBeenCalled();
        expect(records.bookings.add).not.toHaveBeenCalled();
    });

    // validateBooking does NOT catch this: its normalizeDate deliberately maps a
    // missing or malformed date to "" rather than defaulting to today, so an
    // undated booking saves successfully and is then counted by the all-time
    // totals while belonging to no calendar year.
    it.each([
        ["blank", ""],
        ["a non-ISO format", "15.03.2024"],
        ["a non-date string", "tomorrow"]
    ])("addBookingUsecase refuses to persist a booking whose date is %s", async (_label, bookDate) => {
        const save = vi.fn().mockResolvedValue(7);
        const records = createRecordsPortMock();
        const {cID: _cID, ...bookingData} = makeBookingDb({cAccountNumberID: 1, cBookDate: bookDate});

        await expect(
            addBookingUsecase(
                {
                    repositories: createRepositoriesPortMock({...existing(), bookings: {save}}),
                    records,
                    runtime: createRuntimePortMock()
                },
                {bookingData}
            )
        ).rejects.toThrow();

        expect(save).not.toHaveBeenCalled();
        expect(records.bookings.add).not.toHaveBeenCalled();
    });

    // Guarded on update too, or the invariant would hold only for new bookings:
    // an imported undated booking could be re-saved from the form unchanged, and
    // a dated booking could be edited into an undated one.
    it("updateBookingUsecase refuses to persist a booking whose date is blank", async () => {
        const save = vi.fn().mockResolvedValue(1);
        const records = createRecordsPortMock();

        await expect(
            updateBookingUsecase(
                {
                    repositories: createRepositoriesPortMock({...existing(), bookings: {save}}),
                    records,
                    runtime: createRuntimePortMock()
                },
                {booking: makeBookingDb({cID: 1, cBookDate: ""})}
            )
        ).rejects.toThrow();

        expect(save).not.toHaveBeenCalled();
        expect(records.bookings.update).not.toHaveBeenCalled();
    });

    // One such booking makes the export refuse the whole database.
    describe.each([
        ["booking type", {bookingTypes: {findById: vi.fn().mockResolvedValue(null)}}],
        ["stock", {stocks: {findById: vi.fn().mockResolvedValue(null)}}]
    ])("when the %s does not exist", (missing, gone) => {
        const booking = makeBookingDb({cID: 1, cStockID: 5});
        const setup = () => {
            const save = vi.fn().mockResolvedValue(7);
            const records = createRecordsPortMock();
            const repositories = createRepositoriesPortMock({...existing(), ...gone, bookings: {save}});
            return {save, records, deps: {repositories, records, runtime: createRuntimePortMock()}};
        };

        it("addBookingUsecase refuses, and writes nothing", async () => {
            const {save, records, deps} = setup();
            const {cID: _cID, ...bookingData} = booking;

            await expect(addBookingUsecase(deps, {bookingData}))
                .rejects.toMatchObject({code: "xx_missing_record", context: {missing}});
            expect(save).not.toHaveBeenCalled();
            expect(records.bookings.add).not.toHaveBeenCalled();
        });

        it("updateBookingUsecase refuses, and writes nothing", async () => {
            const {save, records, deps} = setup();

            await expect(updateBookingUsecase(deps, {booking}))
                .rejects.toMatchObject({code: "xx_missing_record", context: {missing}});
            expect(save).not.toHaveBeenCalled();
            expect(records.bookings.update).not.toHaveBeenCalled();
        });
    });

    it("addBookingUsecase does not look up a stock for a booking without one", async () => {
        const {bookingTypes} = existing();
        const repositories = createRepositoriesPortMock({bookingTypes});
        const {cID: _cID, ...bookingData} = makeBookingDb({cStockID: 0});

        await addBookingUsecase(
            {repositories, records: createRecordsPortMock(), runtime: createRuntimePortMock()},
            {bookingData}
        );

        expect(repositories.stocks.findById).not.toHaveBeenCalled();
        expect(repositories.bookings.save).toHaveBeenCalled();
    });

    describe("oversell guard", () => {
        const BUY = 1;
        const SELL = 2;
        const bookingTypes = [
            makeBookingTypeDb({cID: BUY, cRole: BOOKING_TYPE_ROLE.BUY}),
            makeBookingTypeDb({cID: SELL, cRole: BOOKING_TYPE_ROLE.SELL})
        ];
        const buy10 = makeBookingDb({cID: 10, cStockID: 5, cBookingTypeID: BUY, cCount: 10, cBookDate: "2024-01-01"});
        const sell10 = makeBookingDb({cID: 11, cStockID: 5, cBookingTypeID: SELL, cCount: 10, cBookDate: "2024-02-01"});

        const deps = (byStock: Record<number, ReturnType<typeof makeBookingDb>[]>, stored: ReturnType<typeof makeBookingDb> | null = null) => {
            const save = vi.fn().mockResolvedValue(99);
            const records = createRecordsPortMock();
            return {
                save,
                records,
                deps: {
                    repositories: createRepositoriesPortMock({
                        bookings: {
                            save,
                            findByStock: vi.fn(async (id: number) => byStock[id] ?? []),
                            findById: vi.fn().mockResolvedValue(stored)
                        },
                        bookingTypes: {
                            findByAccount: vi.fn().mockResolvedValue(bookingTypes),
                            findById: vi.fn(async (id: number) => bookingTypes.find((t) => t.cID === id) ?? null)
                        },
                        stocks: existing().stocks
                    }),
                    records,
                    runtime: createRuntimePortMock()
                }
            };
        };

        describe("a hidden company", () => {
            const run = async (
                write: (d: ReturnType<typeof deps>["deps"]) => Promise<unknown>,
                history: ReturnType<typeof makeBookingDb>[],
                stored: ReturnType<typeof makeBookingDb> | null = null
            ) => {
                const {deps: d, records} = deps({5: history}, stored);
                const saveStock = vi.fn().mockResolvedValue(5);
                d.repositories.stocks.findById = vi.fn(async (cID: number) => makeStockDb({cID, cFadeOut: 1}));
                d.repositories.stocks.save = saveStock;
                await write(d);
                return {saveStock, records};
            };
            const {cID: _buyId, ...newBuy} = buy10;
            const {cID: _sellId, ...newSell} = sell10;

            it.each([
                ["a purchase", (d: ReturnType<typeof deps>["deps"]) => addBookingUsecase(d, {bookingData: newBuy}), [], null],
                ["a deleted sale", (d: ReturnType<typeof deps>["deps"]) => removeBookingUsecase(d, {bookingId: 11}), [buy10, sell10], sell10],
                ["a lowered sale", (d: ReturnType<typeof deps>["deps"]) => updateBookingUsecase(d, {booking: {...sell10, cCount: 4}}), [buy10, sell10], sell10]
            ] as const)("is shown again after %s", async (_label, write, history, stored) => {
                const {saveStock, records} = await run(write, [...history], stored);

                expect(saveStock).toHaveBeenCalledWith(expect.objectContaining({cID: 5, cFadeOut: 0}));
                expect(records.stocks.update).toHaveBeenCalledWith(expect.objectContaining({cID: 5, cFadeOut: 0}));
            });

            it("is shown again when its sale is moved to another company", async () => {
                const buyOther = {...buy10, cID: 12, cStockID: 6};
                const {deps: d} = deps({5: [buy10, sell10], 6: [buyOther]}, sell10);
                d.repositories.stocks.findById = vi.fn(async (cID: number) => makeStockDb({cID, cFadeOut: cID === 5 ? 1 : 0}));
                const saveStock = vi.fn().mockResolvedValue(5);
                d.repositories.stocks.save = saveStock;

                await updateBookingUsecase(d, {booking: {...sell10, cStockID: 6}});

                expect(saveStock.mock.calls.map(([stock]) => [stock.cID, stock.cFadeOut])).toEqual([[5, 0]]);
            });

            it("is not touched by a booking that is refused", async () => {
                const {deps: d} = deps({5: [buy10]});
                const saveStock = vi.fn();
                d.repositories.stocks.findById = vi.fn(async (cID: number) => makeStockDb({cID, cFadeOut: 1}));
                d.repositories.stocks.save = saveStock;

                // Dated before the buy, so it is refused although shares would be left.
                const early = {...newSell, cCount: 5, cBookDate: "2023-12-31"};
                await expect(addBookingUsecase(d, {bookingData: early})).rejects.toMatchObject({code: "xx_oversold_sale"});
                expect(saveStock).not.toHaveBeenCalled();
            });

            it("stays hidden when no shares are left", async () => {
                const {saveStock} = await run((d) => addBookingUsecase(d, {bookingData: newSell}), [buy10]);
                expect(saveStock).not.toHaveBeenCalled();
            });
        });

        it("addBookingUsecase refuses a sale of more shares than are held, and writes nothing", async () => {
            const {deps: d, save, records} = deps({5: [buy10]});
            const {cID: _cID, ...bookingData} = makeBookingDb({cStockID: 5, cBookingTypeID: SELL, cCount: 11, cBookDate: "2024-02-01"});

            await expect(addBookingUsecase(d, {bookingData})).rejects.toMatchObject({code: "xx_oversold_sale"});
            expect(save).not.toHaveBeenCalled();
            expect(records.bookings.add).not.toHaveBeenCalled();
        });

        it("addBookingUsecase refuses a back-dated sale before the buy that would cover it", async () => {
            const {deps: d, save} = deps({5: [buy10]});
            const {cID: _cID, ...bookingData} = makeBookingDb({cStockID: 5, cBookingTypeID: SELL, cCount: 5, cBookDate: "2023-12-31"});

            await expect(addBookingUsecase(d, {bookingData})).rejects.toMatchObject({code: "xx_oversold_sale"});
            expect(save).not.toHaveBeenCalled();
        });

        it("addBookingUsecase accepts selling the whole holding", async () => {
            const {deps: d, save} = deps({5: [buy10]});
            const {cID: _cID, ...bookingData} = makeBookingDb({cStockID: 5, cBookingTypeID: SELL, cCount: 10, cBookDate: "2024-02-01"});

            await addBookingUsecase(d, {bookingData});
            expect(save).toHaveBeenCalled();
        });

        it("updateBookingUsecase refuses lowering a buy below what a later sale sold", async () => {
            const {deps: d, save} = deps({5: [buy10, sell10]}, buy10);

            await expect(updateBookingUsecase(d, {booking: {...buy10, cCount: 5}}))
                .rejects.toMatchObject({code: "xx_oversold_sale"});
            expect(save).not.toHaveBeenCalled();
        });

        it("updateBookingUsecase refuses moving a buy away from the stock whose sale it covers", async () => {
            const {deps: d, save} = deps({5: [buy10, sell10], 6: []}, buy10);

            await expect(updateBookingUsecase(d, {booking: {...buy10, cStockID: 6}}))
                .rejects.toMatchObject({code: "xx_oversold_sale"});
            expect(save).not.toHaveBeenCalled();
        });

        it("removeBookingUsecase refuses deleting a buy that a later sale needs, and deletes nothing", async () => {
            const {deps: d, records} = deps({5: [buy10, sell10]}, buy10);

            await expect(removeBookingUsecase(d, {bookingId: buy10.cID}))
                .rejects.toMatchObject({code: "xx_oversold_delete"});
            expect(d.repositories.bookings.delete).not.toHaveBeenCalled();
            expect(records.bookings.remove).not.toHaveBeenCalled();
        });

        it("removeBookingUsecase allows deleting a sale, a covered buy, or an already oversold stock's buy", async () => {
            const buy5 = makeBookingDb({cID: 12, cStockID: 5, cBookingTypeID: BUY, cCount: 5, cBookDate: "2024-03-01"});
            let {deps: d} = deps({5: [buy10, sell10]}, sell10);
            await removeBookingUsecase(d, {bookingId: sell10.cID});
            expect(d.repositories.bookings.delete).toHaveBeenCalledWith(sell10.cID);

            // The buy after the sale is not needed by it.
            ({deps: d} = deps({5: [buy10, sell10, buy5]}, buy5));
            await removeBookingUsecase(d, {bookingId: buy5.cID});
            expect(d.repositories.bookings.delete).toHaveBeenCalledWith(buy5.cID);

            // Already oversold: the delete creates no NEW oversold sale.
            const oversold = {...sell10, cCount: 15};
            ({deps: d} = deps({5: [buy10, oversold, buy5]}, buy5));
            await removeBookingUsecase(d, {bookingId: buy5.cID});
            expect(d.repositories.bookings.delete).toHaveBeenCalledWith(buy5.cID);
        });

        it("updateBookingUsecase does not lock out an already oversold stock, so it can be repaired", async () => {
            const oversold = {...sell10, cCount: 15};
            const {deps: d, save} = deps({5: [buy10, oversold]}, buy10);

            // An unrelated edit to the buy leaves the pre-existing oversell as is.
            await updateBookingUsecase(d, {booking: {...buy10, cDescription: "note"}});
            expect(save).toHaveBeenCalledTimes(1);
            // And the repair itself goes through.
            await updateBookingUsecase(d, {booking: {...oversold, cCount: 10}});
            expect(save).toHaveBeenCalledTimes(2);
        });
    });

    describe("undo (restoreBookingUsecase)", () => {
        const BUY = 1;
        const SELL = 2;
        const bookingTypes = [
            makeBookingTypeDb({cID: BUY, cRole: BOOKING_TYPE_ROLE.BUY}),
            makeBookingTypeDb({cID: SELL, cRole: BOOKING_TYPE_ROLE.SELL})
        ];
        const buy10 = makeBookingDb({cID: 10, cStockID: 5, cBookingTypeID: BUY, cCount: 10, cBookDate: "2024-01-01"});
        const sell10 = makeBookingDb({cID: 11, cStockID: 5, cBookingTypeID: SELL, cCount: 10, cBookDate: "2024-02-01"});

        function setup(opts: {
            byStock?: Record<number, ReturnType<typeof makeBookingDb>[]>;
            idTaken?: boolean;
            typeExists?: boolean;
            stockExists?: boolean;
            activeAccountId?: number;
        } = {}) {
            const atomicImport = vi.fn().mockResolvedValue(undefined);
            const records = createRecordsPortMock();
            const runtime = createRuntimePortMock();
            const deps = {
                atomicImport,
                records,
                runtime,
                settings: {activeAccountId: opts.activeAccountId ?? 1},
                repositories: createRepositoriesPortMock({
                    bookings: {
                        findByStock: vi.fn(async (id: number) => opts.byStock?.[id] ?? []),
                        findById: vi.fn().mockResolvedValue(opts.idTaken ? buy10 : null)
                    },
                    bookingTypes: {
                        findByAccount: vi.fn().mockResolvedValue(bookingTypes),
                        findById: vi.fn().mockResolvedValue(opts.typeExists === false ? null : bookingTypes[0])
                    },
                    stocks: {
                        findById: vi.fn().mockResolvedValue(opts.stockExists === false ? null : makeStockDb({cID: 5}))
                    }
                })
            };
            return {deps, atomicImport, records, runtime};
        }

        it("removeBookingUsecase returns the stored booking for the undo", async () => {
            const {deps} = setup();
            (deps.repositories.bookings.findById as ReturnType<typeof vi.fn>).mockResolvedValue(sell10);

            await expect(removeBookingUsecase(deps, {bookingId: sell10.cID})).resolves.toEqual({deleted: sell10});
        });

        it("re-adds the booking with its original id and puts it back into the store", async () => {
            const {deps, atomicImport, records, runtime} = setup({byStock: {5: [buy10]}});

            await restoreBookingUsecase(deps, {booking: sell10});

            expect(atomicImport).toHaveBeenCalledWith([
                {storeName: INDEXED_DB.STORE.BOOKINGS.NAME, operations: [{type: "add", data: sell10}]}
            ]);
            expect(records.bookings.add).toHaveBeenCalledWith(sell10, true);
            expect(runtime.clearStocksPages).toHaveBeenCalled();
        });

        it("shows a hidden company again when a purchase is restored", async () => {
            const {deps, records} = setup();
            deps.repositories.stocks.findById = vi.fn().mockResolvedValue(makeStockDb({cID: 5, cFadeOut: 1}));

            await restoreBookingUsecase(deps, {booking: buy10});

            expect(deps.repositories.stocks.save).toHaveBeenCalledWith(expect.objectContaining({cID: 5, cFadeOut: 0}));
            expect(records.stocks.update).toHaveBeenCalledWith(expect.objectContaining({cID: 5, cFadeOut: 0}));
        });

        it("restores into the database only when the booking's account is not the active one", async () => {
            const {deps, atomicImport, records} = setup({byStock: {5: [buy10]}, activeAccountId: 2});

            await restoreBookingUsecase(deps, {booking: sell10});

            expect(atomicImport).toHaveBeenCalled();
            expect(records.bookings.add).not.toHaveBeenCalled();
        });

        it.each([
            ["its id is taken", {idTaken: true}],
            ["its booking type is gone", {typeExists: false}],
            ["its stock is gone", {stockExists: false}]
        ])("refuses with xx_undo_conflict when %s, and writes nothing", async (_label, opts) => {
            const {deps, atomicImport, records} = setup({byStock: {5: [buy10]}, ...opts});

            await expect(restoreBookingUsecase(deps, {booking: sell10}))
                .rejects.toMatchObject({code: "xx_undo_conflict"});
            expect(atomicImport).not.toHaveBeenCalled();
            expect(records.bookings.add).not.toHaveBeenCalled();
        });

        it("does not check a stock for a booking without one", async () => {
            const {deps, atomicImport} = setup({stockExists: false});

            await restoreBookingUsecase(deps, {booking: makeBookingDb({cID: 20, cStockID: 0})});

            expect(deps.repositories.stocks.findById).not.toHaveBeenCalled();
            expect(atomicImport).toHaveBeenCalled();
        });

        it("refuses a sale that edits made since the delete would leave oversold", async () => {
            // The buy was lowered to 5 after the sale of 10 was deleted.
            const {deps, atomicImport} = setup({byStock: {5: [{...buy10, cCount: 5}]}});

            await expect(restoreBookingUsecase(deps, {booking: sell10}))
                .rejects.toMatchObject({code: "xx_oversold_sale"});
            expect(atomicImport).not.toHaveBeenCalled();
        });
    });
});
