/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {BOOKING_TYPE_ROLE, DATE} from "@/domain/constants";
import * as DomainLogic from "@/domain/logic";
import type {BookingDb, RecordsDbData} from "@/domain/types";
import {setActiveTestPinia} from "@test/pinia";
import {makeBookingDb, makeBookingTypeDb, makeStockDb} from "@test/usecases";

// Mock browserStorage
vi.mock("@/adapters/driven/browserStorage", () => ({
    browserAdapter: () => ({})
}));

// Mock storageAdapter
vi.mock("@/adapters/driven/storageAdapter", () => ({
    storageAdapter: () => ({
        getStorage: vi.fn().mockResolvedValue({}),
        setStorage: vi.fn().mockResolvedValue(undefined)
    })
}));

describe("DomainLogic", () => {
    beforeEach(() => {
        setActiveTestPinia();
    });

    describe("calculateTotalSum", () => {
        it("should calculate the correct total for a simple booking", () => {
            const bookings: Partial<BookingDb>[] = [
                {
                    cCredit: 1000,
                    cDebit: 0,
                    cTax: 0,
                    cSourceTax: 0,
                    cTransactionTax: 0,
                    cSoli: 0,
                    cFee: 50
                }
            ];
            // (1000 - 0) - (50 fee) = 950
            expect(DomainLogic.calculateTotalSum(bookings as BookingDb[])).toBe(950);
        });

        it("should return 0 for empty bookings", () => {
            expect(DomainLogic.calculateTotalSum([])).toBe(0);
        });

        it("should handle complex bookings with taxes and fees", () => {
            const bookings: Partial<BookingDb>[] = [
                {
                    cCredit: 500, // Dividend
                    cDebit: 0,
                    cTax: 100, // Capital Gains Tax
                    cSourceTax: 0,
                    cTransactionTax: 0,
                    cSoli: 5.5,
                    cFee: 0
                }
            ];
            // 500 - (100 tax + 5.5 soli) = 394.5
            expect(DomainLogic.calculateTotalSum(bookings as BookingDb[])).toBe(
                394.5
            );
        });
    });

    describe("resolveAccountingTotal", () => {
        it("gives exactly 0 when the rows cancel out but for a float residue", () => {
            expect(100.1 - 70.05 - 30.05).toBeLessThan(0);
            expect(DomainLogic.resolveAccountingTotal(100.1 - 70.05 - 30.05, 0, 0).total).toBe(0);
            expect(DomainLogic.resolveAccountingTotal(100.1 - 70.05, -30.05, 0).total).toBe(0);
        });

        it("adds taxes and fees into the total and shows the rows when either is non-zero", () => {
            expect(DomainLogic.resolveAccountingTotal(1000, 100, 10)).toEqual({
                showTaxesAndFees: true,
                total: 1110
            });
            expect(DomainLogic.resolveAccountingTotal(1000, 0, 10)).toEqual({
                showTaxesAndFees: true,
                total: 1010
            });
            expect(DomainLogic.resolveAccountingTotal(1000, 100, 0)).toEqual({
                showTaxesAndFees: true,
                total: 1100
            });
        });

        it("hides the rows and returns finalSum alone when both are zero", () => {
            expect(DomainLogic.resolveAccountingTotal(1000, 0, 0)).toEqual({
                showTaxesAndFees: false,
                total: 1000
            });
        });

        // Regression: ShowAccounting used to gate this on `records.isDepot`
        // instead of on the figures themselves. `cWithDepot` can be switched
        // off on an account that still carries Buy/Sell/Dividend booking
        // types and fee/tax-bearing bookings (turning it off deletes
        // nothing), so a formerly-depot account could still have real,
        // non-zero fees/taxes that the old gate silently dropped from both
        // the visible rows and the total — disagreeing with
        // calculateTotalSum, which always subtracts fees+taxes regardless of
        // the account's current depot flag.
        it("still shows and counts non-zero fees/taxes for a formerly-depot account", () => {
            // Simulates a formerly-depot account (isDepot now false) that
            // still has a booked fee, matching calculateTotalSum's own
            // unconditional treatment of the same booking.
            expect(DomainLogic.resolveAccountingTotal(-1000, 0, 10)).toEqual({
                showTaxesAndFees: true,
                total: -990
            });
        });
    });

    describe("calculateSumFees", () => {
        it("should sum fees only for the specified year", () => {
            const bookings: Partial<BookingDb>[] = [
                {cBookDate: "2024-01-01", cFee: 10},
                {cBookDate: "2024-06-01", cFee: 15},
                {cBookDate: "2023-12-31", cFee: 20}
            ];
            // Fees are stored as the signed cFee (debit-positive) in your logic
            // 2024: -10 + -15 = -25
            expect(DomainLogic.calculateSumFees(bookings as BookingDb[], 2024)).toBe(
                -25
            );
        });

        // An undated booking belongs to no calendar year, but it IS counted by
        // calculateSumAllFees. Without a year that selects it, the all-time
        // figure could not be reproduced from any per-year selection and the
        // difference was unaccounted for on screen.
        it("collects undated bookings under DATE.UNDATED_YEAR, and no calendar year claims them", () => {
            const bookings: Partial<BookingDb>[] = [
                {cBookDate: "2024-01-01", cFee: 10},
                {cBookDate: "", cFee: 5},
                // Malformed, not blank: normalizeDate would map this to "" on
                // any write path, but a pre-existing DB row reaches here as-is.
                {cBookDate: "15.03.2024", cFee: 3}
            ];
            const all = bookings as BookingDb[];

            expect(DomainLogic.calculateSumFees(all, DATE.UNDATED_YEAR)).toBe(-8);
            expect(DomainLogic.calculateSumFees(all, 2024)).toBe(-10);
            // The whole point: the year rows now reconcile with the all-time row.
            expect(DomainLogic.calculateSumFees(all, 2024) + DomainLogic.calculateSumFees(all, DATE.UNDATED_YEAR))
                .toBe(DomainLogic.calculateSumAllFees(all));
        });

        // utcDate throws an AppError on a non-empty, non-ISO string, and nothing
        // re-validates on the DB read path — so this used to take down the whole
        // accounting view rather than mis-bucket one row.
        it("does not throw on a malformed cBookDate", () => {
            const bookings = [
                {cBookDate: "15.03.2024", cFee: 3}
            ] as BookingDb[];

            expect(() => DomainLogic.calculateSumFees(bookings, 2024)).not.toThrow();
            expect(() => DomainLogic.calculateSumTaxes(bookings, 2024)).not.toThrow();
            expect(() => DomainLogic.aggregateBookingsPerType(bookings, [], 2024)).not.toThrow();
        });
    });

    describe("calculateSumAllTaxes", () => {
        it("sums all four tax fields of every booking, negated, undated rows included", () => {
            const bookings: Partial<BookingDb>[] = [
                {cBookDate: "2024-01-01", cTax: 10, cSourceTax: 2, cTransactionTax: 1, cSoli: 0.55},
                {cBookDate: "2023-06-01", cTax: 5, cSourceTax: 0, cTransactionTax: 0, cSoli: 0},
                {cBookDate: "", cTax: 1, cSourceTax: 0, cTransactionTax: 0, cSoli: 0}
            ];
            const all = bookings as BookingDb[];

            expect(DomainLogic.calculateSumAllTaxes(all)).toBe(-19.55);
            // Reconciles with the per-year figures, the undated bucket included.
            expect(
                DomainLogic.calculateSumTaxes(all, 2024)
                + DomainLogic.calculateSumTaxes(all, 2023)
                + DomainLogic.calculateSumTaxes(all, DATE.UNDATED_YEAR)
            ).toBeCloseTo(DomainLogic.calculateSumAllTaxes(all), 10);
        });

        it("is 0 for no bookings", () => {
            expect(DomainLogic.calculateSumAllTaxes([])).toBe(0);
        });
    });

    describe("calculateTotalDepotValue", () => {
        const run = (stocks: { mPortfolio?: number; mValue?: number }[]) =>
            DomainLogic.calculateTotalDepotValue(stocks as Parameters<typeof DomainLogic.calculateTotalDepotValue>[0]);

        it("sums holding times current value, rounded to cents", () => {
            expect(run([{mPortfolio: 10, mValue: 12.345}, {mPortfolio: 3, mValue: 100}])).toBe(423.45);
        });

        it("skips holdings below the 0.1-share threshold and unknown holdings", () => {
            expect(run([
                {mPortfolio: 0.05, mValue: 1000},
                {mPortfolio: undefined, mValue: 1000},
                {mPortfolio: 0.1, mValue: 10}
            ])).toBe(1);
        });

        it("counts a holding without a current value as 0", () => {
            expect(run([{mPortfolio: 5, mValue: undefined}, {mPortfolio: 2, mValue: 3}])).toBe(6);
        });
    });

    describe("calculatePortfolioByStockId / calculateInvestByStockId / getDividendBookingsByStockId", () => {
        // Deliberately not 1/2/3 — booking-type ids are only ever 1/2/3 for the first
        // depot account ever created in a given IndexedDB instance; classification must
        // follow each type's cRole, not a fixed literal id.
        const bookingTypes = [
            {cID: 41, cRole: "buy" as const},
            {cID: 42, cRole: "sell" as const},
            {cID: 43, cRole: "dividend" as const}
        ];

        it("computes portfolio quantity and invest value using cRole, not fixed literal ids", () => {
            const bookings: Partial<BookingDb>[] = [
                {cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 1000, cBookDate: "2024-01-01"},
                {cStockID: 5, cBookingTypeID: 42, cCount: 4, cBookDate: "2024-02-01"}
            ];

            expect(
                DomainLogic.calculatePortfolioByStockId(bookings as BookingDb[], 5, bookingTypes)
            ).toBe(6);
            expect(
                DomainLogic.calculateInvestByStockId(bookings as BookingDb[], 5, bookingTypes)
            ).toBe(600);
        });

        it("keeps the FIFO cost basis stable when a booking has no cBookDate", () => {
            // validateBooking's normalizeDate() yields "" for a missing/malformed
            // date, which a backup import can carry in. new Date("") is an invalid date, and the
            // old `new Date(...)` subtraction comparator therefore returned NaN. This
            // does not merely misplace that row, it leaves the sort order
            // ARBITRARY for the whole array, so the FIFO walk charged the cost
            // basis to whichever BUY lots happened to land first.
            //
            // 10 shares remain (30 bought, 20 sold). FIFO means the NEWEST lot is
            // the one still held, so the invest value must be the 2024 lot's 300 —
            // and must not depend on the order the bookings arrive in.
            const lots: Partial<BookingDb>[] = [
                {cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 100, cBookDate: "2020-01-01"},
                {cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 999, cBookDate: ""},
                {cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 300, cBookDate: "2024-01-01"},
                {cStockID: 5, cBookingTypeID: 42, cCount: 20, cBookDate: "2025-01-01"}
            ];

            const permutations: Partial<BookingDb>[][] = [
                lots,
                [lots[1], lots[0], lots[2], lots[3]],
                [lots[2], lots[1], lots[0], lots[3]],
                [lots[3], lots[2], lots[1], lots[0]]
            ];

            const results = permutations.map((bookings) =>
                DomainLogic.calculateInvestByStockId(bookings as BookingDb[], 5, bookingTypes)
            );

            expect(DomainLogic.calculatePortfolioByStockId(lots as BookingDb[], 5, bookingTypes)).toBe(10);
            // Every permutation must agree...
            expect(new Set(results).size).toBe(1);
            // ...on the newest lot's cost, never the dateless row's 999.
            expect(results[0]).toBe(300);
        });

        it("returns dividend bookings for a stock using cRole, not a fixed literal id", () => {
            const bookings: Partial<BookingDb>[] = [
                {cID: 900, cStockID: 5, cBookingTypeID: 43, cExDate: "2024-03-01", cCredit: 12.5, cDebit: 0},
                {cID: 901, cStockID: 5, cBookingTypeID: 41, cExDate: "2024-04-01", cCredit: 0, cDebit: 0},
                // The bank took the dividend back.
                {cID: 902, cStockID: 5, cBookingTypeID: 43, cExDate: "2024-03-01", cCredit: 0, cDebit: 12.5}
            ];

            expect(
                DomainLogic.getDividendBookingsByStockId(bookings as BookingDb[], 5, bookingTypes)
                // Field is named `exDate`, not `year`: it carries the booking's
                // full cExDate, and the column rendering it is labeled
                // "Ex-date"/"Ex-Tag".
            ).toEqual([
                {id: 900, exDate: "2024-03-01", sum: 12.5},
                {id: 902, exDate: "2024-03-01", sum: -12.5}
            ]);
        });
    });

    describe("findOversoldSaleIds", () => {
        const bookingTypes = [
            {cID: 41, cRole: "buy" as const},
            {cID: 42, cRole: "sell" as const},
            {cID: 43, cRole: "dividend" as const}
        ];
        const run = (bookings: Partial<BookingDb>[], stockId = 5) =>
            DomainLogic.findOversoldSaleIds(bookings as BookingDb[], stockId, bookingTypes);

        it("flags the sale that sells more than is held at its date (the documented gap scenario)", () => {
            expect(run([
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 10, cBookDate: "2024-01-01"},
                {cID: 2, cStockID: 5, cBookingTypeID: 42, cCount: 15, cBookDate: "2024-01-02"},
                {cID: 3, cStockID: 5, cBookingTypeID: 41, cCount: 10, cBookDate: "2024-01-03"}
            ])).toEqual([2]);
        });

        it("accepts selling exactly the holding, and fractional dust below the threshold", () => {
            expect(run([
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 10.05, cBookDate: "2024-01-01"},
                {cID: 2, cStockID: 5, cBookingTypeID: 42, cCount: 10.1, cBookDate: "2024-01-02"},
                {cID: 3, cStockID: 5, cBookingTypeID: 41, cCount: 4, cBookDate: "2024-01-03"},
                {cID: 4, cStockID: 5, cBookingTypeID: 42, cCount: 4, cBookDate: "2024-01-04"}
            ])).toEqual([]);
        });

        it("lets a same-day buy cover a same-day sale, whatever the ids", () => {
            expect(run([
                {cID: 9, cStockID: 5, cBookingTypeID: 41, cCount: 10, cBookDate: "2024-01-01"},
                {cID: 1, cStockID: 5, cBookingTypeID: 42, cCount: 10, cBookDate: "2024-01-01"}
            ])).toEqual([]);
        });

        it("ignores other stocks and dividends, and returns [] when the account has no sell type", () => {
            const bookings: Partial<BookingDb>[] = [
                {cID: 1, cStockID: 6, cBookingTypeID: 41, cCount: 100, cBookDate: "2024-01-01"},
                {cID: 2, cStockID: 5, cBookingTypeID: 43, cCount: 100, cBookDate: "2024-01-01"},
                {cID: 3, cStockID: 5, cBookingTypeID: 42, cCount: 1, cBookDate: "2024-01-02"}
            ];
            expect(run(bookings)).toEqual([3]);
            expect(DomainLogic.findOversoldSaleIds(bookings as BookingDb[], 5, [bookingTypes[0]])).toEqual([]);
        });

        it("agrees with getRealizedWinLossByStockId's 'cost unknown' rows", () => {
            const bookings: Partial<BookingDb>[] = [
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 100, cBookDate: "2024-01-01"},
                {cID: 2, cStockID: 5, cBookingTypeID: 42, cCount: 15, cCredit: 150, cBookDate: "2024-01-02"},
                {cID: 3, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 120, cBookDate: "2024-01-03"},
                {cID: 4, cStockID: 5, cBookingTypeID: 42, cCount: 4, cCredit: 50, cBookDate: "2024-01-04"}
            ];
            const unknown = DomainLogic.getRealizedWinLossByStockId(bookings as BookingDb[], 5, bookingTypes)
                .filter((e) => e.winLoss === null).map((e) => e.id);
            expect(run(bookings)).toEqual(unknown);
        });
    });

    describe("findOversoldStocks", () => {
        // Two accounts with their own buy/sell types: type ids are global, so
        // a stock must be replayed with its own account's types only.
        const bookingTypes = [
            makeBookingTypeDb({cID: 1, cAccountNumberID: 1, cRole: BOOKING_TYPE_ROLE.BUY}),
            makeBookingTypeDb({cID: 2, cAccountNumberID: 1, cRole: BOOKING_TYPE_ROLE.SELL}),
            makeBookingTypeDb({cID: 3, cAccountNumberID: 2, cRole: BOOKING_TYPE_ROLE.BUY}),
            makeBookingTypeDb({cID: 4, cAccountNumberID: 2, cRole: BOOKING_TYPE_ROLE.SELL})
        ];
        const stocks = [
            makeStockDb({cID: 10, cCompany: "Alpha", cAccountNumberID: 1}),
            makeStockDb({cID: 11, cCompany: "Beta", cAccountNumberID: 1}),
            makeStockDb({cID: 20, cCompany: "Gamma", cAccountNumberID: 2})
        ];
        const b = (cID: number, cStockID: number, cBookingTypeID: number, cCount: number, cBookDate: string, cAccountNumberID = 1) =>
            makeBookingDb({cID, cStockID, cBookingTypeID, cCount, cBookDate, cAccountNumberID});

        it("returns the stocks with an oversold sale, and none for a clean database", () => {
            const bookings = [
                b(1, 10, 1, 10, "2024-01-01"),
                b(2, 10, 2, 15, "2024-01-02"),  // Alpha: oversold
                b(3, 10, 1, 10, "2024-01-03"),
                b(4, 11, 1, 10, "2024-01-01"),
                b(5, 11, 2, 10, "2024-01-02"),  // Beta: sells exactly the holding
                b(6, 20, 3, 5, "2024-01-01", 2),
                b(7, 20, 4, 5, "2024-01-02", 2) // Gamma: fine, account 2's types
            ];
            expect(DomainLogic.findOversoldStocks({bookings, stocks, bookingTypes})).toEqual([{cID: 10, cCompany: "Alpha"}]);
            expect(DomainLogic.findOversoldStocks({bookings: bookings.filter((x) => x.cID !== 2), stocks, bookingTypes})).toEqual([]);
        });

        it("does not read another account's type ids as this stock's buy/sell", () => {
            // Type 3 is account 2's BUY. On account 1's stock it is no trade at
            // all, so the sale of 5 is uncovered.
            const bookings = [b(1, 10, 3, 5, "2024-01-01"), b(2, 10, 2, 5, "2024-01-02")];
            expect(DomainLogic.findOversoldStocks({bookings, stocks, bookingTypes})).toEqual([{cID: 10, cCompany: "Alpha"}]);
        });
    });

    describe("calculateRealizedWinLoss", () => {
        const bookingTypes = [
            {cID: 41, cRole: "buy" as const},
            {cID: 42, cRole: "sell" as const}
        ];
        const bookings: Partial<BookingDb>[] = [
            // Stock 5: bought 2020, sold in two years — the 2022 sale's cost
            // comes from the 2020 purchase, outside the selected year.
            {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 100, cBookDate: "2020-01-01"},
            {cID: 2, cStockID: 5, cBookingTypeID: 42, cCount: 5, cCredit: 80, cBookDate: "2021-06-01"},
            {cID: 3, cStockID: 5, cBookingTypeID: 42, cCount: 5, cCredit: 40, cBookDate: "2022-06-01"},
            // Stock 6: one sale in 2022.
            {cID: 4, cStockID: 6, cBookingTypeID: 41, cCount: 2, cDebit: 20, cBookDate: "2022-01-01"},
            {cID: 5, cStockID: 6, cBookingTypeID: 42, cCount: 2, cCredit: 50, cBookDate: "2022-03-01"},
            // Stock 7: sale without any purchase — cost unknown, left out.
            {cID: 6, cStockID: 7, cBookingTypeID: 42, cCount: 1, cCredit: 999, cBookDate: "2022-04-01"},
            // Stock 8: undated legacy sale.
            {cID: 7, cStockID: 8, cBookingTypeID: 41, cCount: 1, cDebit: 10, cBookDate: ""},
            {cID: 8, cStockID: 8, cBookingTypeID: 42, cCount: 1, cCredit: 13, cBookDate: ""}
        ];
        const run = (year?: number) =>
            DomainLogic.calculateRealizedWinLoss(bookings as BookingDb[], bookingTypes, year);

        it("sums every stock's FIFO gains over all years", () => {
            // 30 + (-10) + 30 + 3
            expect(run()).toBe(53);
        });

        it("attributes a sale to its own year, with cost from earlier years", () => {
            expect(run(2021)).toBe(30);
            expect(run(2022)).toBe(20);
            expect(run(2020)).toBe(0);
        });

        it("selects undated sales with DATE.UNDATED_YEAR", () => {
            expect(run(DATE.UNDATED_YEAR)).toBe(3);
        });

        it("is 0 for an account without a sell booking type", () => {
            expect(DomainLogic.calculateRealizedWinLoss(bookings as BookingDb[], [{cID: 41, cRole: "buy"}])).toBe(0);
        });
    });

    describe("getRealizedWinLossByStockId", () => {
        const bookingTypes = [
            {cID: 41, cRole: "buy" as const},
            {cID: 42, cRole: "sell" as const},
            {cID: 43, cRole: "dividend" as const}
        ];
        const run = (bookings: Partial<BookingDb>[], stockId = 5) =>
            DomainLogic.getRealizedWinLossByStockId(bookings as BookingDb[], stockId, bookingTypes);

        it("charges each sale the cost of the OLDEST remaining lots (FIFO), newest sale first", () => {
            const bookings: Partial<BookingDb>[] = [
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 100, cBookDate: "2020-01-01"},
                {cID: 2, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 200, cBookDate: "2021-01-01"},
                // 15 sold: all of lot 1 (100) + half of lot 2 (100) = 200 cost.
                {cID: 3, cStockID: 5, cBookingTypeID: 42, cCount: 15, cCredit: 450, cBookDate: "2022-01-01"},
                // 5 sold: the rest of lot 2 = 100 cost.
                {cID: 4, cStockID: 5, cBookingTypeID: 42, cCount: 5, cCredit: 60, cBookDate: "2023-01-01"},
                // Other stock and a dividend: ignored.
                {cID: 5, cStockID: 6, cBookingTypeID: 42, cCount: 1, cCredit: 999, cBookDate: "2023-01-01"},
                {cID: 6, cStockID: 5, cBookingTypeID: 43, cCount: 0, cCredit: 7, cBookDate: "2023-01-01"}
            ];

            expect(run(bookings)).toEqual([
                {id: 4, bookDate: "2023-01-01", count: 5, proceeds: 60, winLoss: -40},
                {id: 3, bookDate: "2022-01-01", count: 15, proceeds: 450, winLoss: 250}
            ]);
        });

        it("keeps a fractional remainder below 0.1 shares, with its cost, in the lot", () => {
            const bookings: Partial<BookingDb>[] = [
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 1.05, cDebit: 105, cBookDate: "2024-01-01"},
                {cID: 2, cStockID: 5, cBookingTypeID: 41, cCount: 1, cDebit: 200, cBookDate: "2024-02-01"},
                {cID: 3, cStockID: 5, cBookingTypeID: 42, cCount: 1, cCredit: 150, cBookDate: "2024-03-01"},
                // 0.05 left in lot 1 (cost 5) + all of lot 2 (cost 200).
                {cID: 4, cStockID: 5, cBookingTypeID: 42, cCount: 1.05, cCredit: 315, cBookDate: "2024-04-01"}
            ];
            expect(run(bookings).map((r) => r.winLoss)).toEqual([110, 50]);
        });

        it("does not report 'cost unknown' when fractional remainders cover the sale", () => {
            const bookings: Partial<BookingDb>[] = [
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 1.05, cDebit: 105, cBookDate: "2024-01-01"},
                {cID: 2, cStockID: 5, cBookingTypeID: 41, cCount: 1.05, cDebit: 105, cBookDate: "2024-01-02"},
                {cID: 3, cStockID: 5, cBookingTypeID: 41, cCount: 1, cDebit: 100, cBookDate: "2024-01-03"},
                {cID: 4, cStockID: 5, cBookingTypeID: 42, cCount: 1, cCredit: 100, cBookDate: "2024-02-01"},
                {cID: 5, cStockID: 5, cBookingTypeID: 42, cCount: 1, cCredit: 100, cBookDate: "2024-02-02"},
                {cID: 6, cStockID: 5, cBookingTypeID: 42, cCount: 1.1, cCredit: 110, cBookDate: "2024-02-03"}
            ];
            expect(run(bookings)[0].winLoss).toBeCloseTo(0, 2);
        });

        it("does not depend on the order bookings arrive in", () => {
            const bookings: Partial<BookingDb>[] = [
                {cID: 3, cStockID: 5, cBookingTypeID: 42, cCount: 15, cCredit: 450, cBookDate: "2022-01-01"},
                {cID: 2, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 200, cBookDate: "2021-01-01"},
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 100, cBookDate: "2020-01-01"}
            ];
            expect(run(bookings)[0].winLoss).toBe(250);
        });

        it("lets a same-day buy cover a same-day sale (day trade)", () => {
            const bookings: Partial<BookingDb>[] = [
                {cID: 2, cStockID: 5, cBookingTypeID: 42, cCount: 10, cCredit: 120, cBookDate: "2024-05-02"},
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 100, cBookDate: "2024-05-02"}
            ];
            expect(run(bookings)[0].winLoss).toBe(20);
        });

        it("reports an unknown (null) win/loss instead of zero cost when buys do not cover the sale", () => {
            const bookings: Partial<BookingDb>[] = [
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 5, cDebit: 50, cBookDate: "2020-01-01"},
                {cID: 2, cStockID: 5, cBookingTypeID: 42, cCount: 10, cCredit: 200, cBookDate: "2021-01-01"}
            ];
            expect(run(bookings)[0].winLoss).toBeNull();
        });

        it("agrees with calculateInvestByStockId on which lots remain held", () => {
            const bookings: Partial<BookingDb>[] = [
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 100, cBookDate: "2020-01-01"},
                {cID: 2, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 300, cBookDate: "2021-01-01"},
                {cID: 3, cStockID: 5, cBookingTypeID: 42, cCount: 10, cCredit: 250, cBookDate: "2022-01-01"}
            ];
            // Sold lot 1 (cost 100) -> gain 150; lot 2 (300) still held.
            expect(run(bookings)[0].winLoss).toBe(150);
            expect(DomainLogic.calculateInvestByStockId(bookings as BookingDb[], 5, bookingTypes)).toBe(300);
        });

        it("agrees with calculateInvestByStockId for same-day buys, whatever the array order", () => {
            const buy1 = {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 1000, cBookDate: "2020-01-01"};
            const buy2 = {cID: 2, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 1100, cBookDate: "2020-01-01"};
            const sell = {cID: 3, cStockID: 5, cBookingTypeID: 42, cCount: 10, cCredit: 1200, cBookDate: "2020-06-01"};
            // Loaded from the DB (id order) vs. added this session (prepended):
            // the held lot must be the newer one (id 2) either way.
            for (const bookings of [[buy1, buy2, sell], [sell, buy2, buy1]] as Partial<BookingDb>[][]) {
                expect(run(bookings)[0].winLoss).toBe(200);
                expect(DomainLogic.calculateInvestByStockId(bookings as BookingDb[], 5, bookingTypes)).toBe(1100);
            }
        });

        it("returns an empty list for a stock without sales", () => {
            expect(run([
                {cID: 1, cStockID: 5, cBookingTypeID: 41, cCount: 10, cDebit: 100, cBookDate: "2020-01-01"}
            ])).toEqual([]);
        });
    });

    describe("applyBookingRoleInvariants", () => {
        const bookingTypes = [
            {cID: 41, cRole: "buy" as const},
            {cID: 42, cRole: "sell" as const},
            {cID: 43, cRole: "dividend" as const},
            {cID: 44, cRole: "other" as const}
        ];

        const staleBooking: BookingDb = {
            cID: 1,
            cBookDate: "2024-01-01",
            cExDate: "2024-01-01",
            cDebit: 0,
            cCredit: 0,
            cDescription: "",
            cCount: 10,
            cBookingTypeID: 41,
            cAccountNumberID: 1,
            cStockID: 5,
            // Negative: the credit side of what used to be a Credit/Debit pair
            // (see BookingDb's cSoli/cTax/.../cTransactionTax doc comment).
            cSoli: -1,
            cTax: -2,
            cFee: -3,
            cSourceTax: -4,
            cTransactionTax: -5,
            cMarketPlace: "XETRA"
        };

        it("keeps fee/transactionTax and drops tax/soli/sourceTax for a buy-role booking", () => {
            const result = DomainLogic.applyBookingRoleInvariants(
                {...staleBooking, cBookingTypeID: 41},
                bookingTypes
            );

            expect(result).toMatchObject({
                cStockID: 5,
                cCount: 10,
                cMarketPlace: "XETRA",
                cFee: -3,
                cTransactionTax: -5,
                cSoli: 0,
                cTax: 0,
                cSourceTax: 0
            });
        });

        it("keeps fee/tax/soli/sourceTax and drops transactionTax for a sell-role booking", () => {
            const result = DomainLogic.applyBookingRoleInvariants(
                {...staleBooking, cBookingTypeID: 42},
                bookingTypes
            );

            expect(result).toMatchObject({
                cStockID: 5,
                cCount: 10,
                cMarketPlace: "XETRA",
                cFee: -3,
                cSoli: -1,
                cTax: -2,
                cSourceTax: -4,
                cTransactionTax: 0
            });
        });

        it("clears every role-inapplicable field for an 'other'-role booking (e.g. a backup exported before roles existed)", () => {
            const result = DomainLogic.applyBookingRoleInvariants(
                {...staleBooking, cBookingTypeID: 44},
                bookingTypes
            );

            expect(result).toMatchObject({
                cStockID: 0,
                cCount: 0,
                cMarketPlace: "",
                cFee: 0,
                cSoli: 0,
                cTax: 0,
                cSourceTax: 0,
                cTransactionTax: 0
            });
        });

        it("treats an unresolvable cBookingTypeID (no matching booking type) the same as 'other'", () => {
            const result = DomainLogic.applyBookingRoleInvariants(
                {...staleBooking, cBookingTypeID: 999},
                bookingTypes
            );

            expect(result.cStockID).toBe(0);
            expect(result.cFee).toBe(0);
        });
    });

    describe("initializeRecords", () => {
        it("should initialize records correctly", async () => {
            const storesDB: RecordsDbData = {
                accountsDB: [
                    {cID: 1, cSwift: "S", cIban: "I", cLogoUrl: "L", cWithDepot: false, cCurrency: "EUR"}
                ],
                bookingsDB: [],
                bookingTypesDB: [],
                stocksDB: []
            };

            const mockStores = {
                accounts: {clean: vi.fn(), add: vi.fn(), items: [{cID: 1}]},
                bookings: {clean: vi.fn(), add: vi.fn(), items: []},
                bookingTypes: {clean: vi.fn(), add: vi.fn()},
                stocks: {clean: vi.fn(), add: vi.fn()},
                settings: {activeAccountId: 1},
                alerts: {info: vi.fn()}
            };

            const messages = {title: "Title", message: "Message"};

            await DomainLogic.initializeRecords(
                storesDB,
                mockStores as unknown as Parameters<typeof DomainLogic.initializeRecords>[1],
                messages
            );

            expect(mockStores.accounts.clean).toHaveBeenCalled();
            expect(mockStores.accounts.add).toHaveBeenCalledWith(
                storesDB.accountsDB[0]
            );
            expect(mockStores.stocks.add).toHaveBeenCalled(); // Default stock
        });
    });

    describe("hasBookings", () => {
        it("should return true if stock has bookings", () => {
            const bookings: Array<Pick<BookingDb, "cStockID">> = [{cStockID: 1}, {cStockID: 2}];
            expect(DomainLogic.hasBookings(1, bookings)).toBe(true);
        });

        it("should return false if stock has no bookings", () => {
            const bookings: Array<Pick<BookingDb, "cStockID">> = [{cStockID: 2}, {cStockID: 3}];
            expect(DomainLogic.hasBookings(1, bookings)).toBe(false);
        });

        it("should return false for empty bookings", () => {
            expect(DomainLogic.hasBookings(1, [])).toBe(false);
        });
    });

    describe("resolveDisplayCurrency", () => {
        const accounts = [
            {cID: 1, cCurrency: "EUR"},
            {cID: 2, cCurrency: "USD"}
        ];

        it("returns the active account's currency", () => {
            expect(DomainLogic.resolveDisplayCurrency(accounts, 2, "EUR")).toBe("USD");
        });

        // The whole point of the change: the account decides, and nothing about
        // the user's language is consulted. A caller passing a fallback that
        // disagrees with the active account must not win.
        it("prefers the active account over the app-level fallback", () => {
            expect(DomainLogic.resolveDisplayCurrency(accounts, 1, "USD")).toBe("EUR");
        });

        it("falls back to the app default when no account is active", () => {
            expect(DomainLogic.resolveDisplayCurrency(accounts, -1, "USD")).toBe("USD");
        });

        it("falls back when the active id names an account that no longer exists", () => {
            expect(DomainLogic.resolveDisplayCurrency(accounts, 99, "USD")).toBe("USD");
        });

        // Defence in depth for a row that predates migration 29 in some way the
        // migration did not reach: an empty cCurrency must not render as an
        // empty currency symbol, it must fall through.
        it("falls through a blank account currency to the fallback", () => {
            expect(
                DomainLogic.resolveDisplayCurrency([{cID: 1, cCurrency: ""}], 1, "USD")
            ).toBe("USD");
        });

        it("ends at EUR when even the fallback is empty", () => {
            expect(DomainLogic.resolveDisplayCurrency([], -1, "")).toBe("EUR");
        });
    });
});


// All data lives only in the browser profile; the app reminds the user to
// export when there is data and no recent backup.
describe("isBackupReminderDue", () => {
    const day = 86_400_000;
    const now = 1_800_000_000_000;
    const due = DomainLogic.BACKUP_REMINDER_DAYS;

    it("is due when there is data and no export was ever made", () => {
        expect(DomainLogic.isBackupReminderDue(0, now, true)).toBe(true);
    });

    it("is not due without data", () => {
        expect(DomainLogic.isBackupReminderDue(0, now, false)).toBe(false);
    });

    it("is due from the configured age of the last export on, not before", () => {
        expect(DomainLogic.isBackupReminderDue(now - (due * day - 1), now, true)).toBe(false);
        expect(DomainLogic.isBackupReminderDue(now - due * day, now, true)).toBe(true);
    });

    it("treats a corrupt stored value as never exported", () => {
        expect(DomainLogic.isBackupReminderDue(Number.NaN, now, true)).toBe(true);
    });
});

describe("remembered FX rates", () => {
    const NOW = Date.UTC(2026, 11, 20);
    const DAY = 86_400_000;

    describe("readLastFxRates", () => {
        it("keeps valid entries", () => {
            expect(DomainLogic.readLastFxRates({EURUSD: {rate: 1.08, at: NOW}})).toEqual({EURUSD: {rate: 1.08, at: NOW}});
        });

        it.each([
            ["not an object", "x"],
            ["null", null],
            ["an array", [{rate: 1, at: NOW}]]
        ])("returns nothing for %s", (_label, raw) => {
            expect(DomainLogic.readLastFxRates(raw)).toEqual({});
        });

        it("drops malformed entries and keeps the rest", () => {
            expect(DomainLogic.readLastFxRates({
                EURUSD: {rate: 1.08, at: NOW},
                eurchf: {rate: 0.95, at: NOW},
                EURGBP: {rate: "0.85", at: NOW},
                EURJPY: {rate: 0, at: NOW},
                EURCAD: {rate: Number.NaN, at: NOW},
                EURAUD: {rate: 1.6},
                EURSEK: null
            })).toEqual({EURUSD: {rate: 1.08, at: NOW}});
        });
    });

    describe("rememberFxRates", () => {
        it("adds fetched rates with the given time and keeps the others, without changing the input", () => {
            const cache = {EURCHF: {rate: 0.95, at: NOW - DAY}};

            const next = DomainLogic.rememberFxRates(cache, [{key: "EURUSD", value: 1.1}], NOW);

            expect(next).toEqual({EURCHF: {rate: 0.95, at: NOW - DAY}, EURUSD: {rate: 1.1, at: NOW}});
            expect(cache).toEqual({EURCHF: {rate: 0.95, at: NOW - DAY}});
        });

        it("ignores an unusable fetched value instead of overwriting a good one", () => {
            const cache = {EURUSD: {rate: 1.08, at: NOW - DAY}};

            expect(DomainLogic.rememberFxRates(cache, [{key: "EURUSD", value: Number.NaN}], NOW)).toEqual(cache);
        });
    });

    describe("fallbackFxRates", () => {
        const cache = {
            EURUSD: {rate: 1.08, at: NOW - DAY},
            USDEUR: {rate: 0.92, at: NOW - 30 * DAY}
        };

        it("returns the remembered rate for a missing pair within the age limit", () => {
            expect(DomainLogic.fallbackFxRates(cache, ["EURUSD"], NOW, 7 * DAY))
                .toEqual([{key: "EURUSD", value: 1.08, at: NOW - DAY}]);
        });

        it("skips a rate older than the limit", () => {
            expect(DomainLogic.fallbackFxRates(cache, ["USDEUR"], NOW, 7 * DAY)).toEqual([]);
        });

        it("never borrows another pair's rate", () => {
            expect(DomainLogic.fallbackFxRates(cache, ["EURCHF"], NOW, 7 * DAY)).toEqual([]);
        });
    });
});
