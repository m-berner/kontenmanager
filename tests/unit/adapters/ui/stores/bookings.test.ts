/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it} from "vitest";
import {setActiveTestPinia} from "@test/pinia";
import {useBookingsStore} from "@/adapters/ui/stores/bookings";
import type {BookingDb} from "@/domain/types";

describe("Bookings Store", () => {
    beforeEach(() => {
        setActiveTestPinia();
    });

    const sampleBooking: BookingDb = {
        cID: 1,
        cStockID: 1,
        cCount: 10,
        cBookingTypeID: 1, // Buy
        cCredit: 0,
        cDebit: 1000,
        cBookDate: "2024-01-01",
        cExDate: "",
        cDescription: "Test purchase",
        cMarketPlace: "XETRA",
        cAccountNumberID: 1,
        cTax: 0,
        cSourceTax: 0,
        cTransactionTax: 0,
        cSoli: 0,
        cFee: 5
    };

    it("should add a booking", () => {
        const bookingsStore = useBookingsStore();
        bookingsStore.add(sampleBooking);
        expect(bookingsStore.items).toHaveLength(1);
        expect(bookingsStore.items[0].cDescription).toBe("Test purchase");
    });

    it("should update a booking", () => {
        const bookingsStore = useBookingsStore();
        bookingsStore.add(sampleBooking);

        const updatedBooking = {
            ...sampleBooking,
            cDescription: "Updated description"
        };
        bookingsStore.update(updatedBooking);

        expect(bookingsStore.items[0].cDescription).toBe("Updated description");
    });

    it("should remove a booking", () => {
        const bookingsStore = useBookingsStore();
        bookingsStore.add(sampleBooking);
        expect(bookingsStore.items).toHaveLength(1);

        bookingsStore.remove(sampleBooking.cID);
        expect(bookingsStore.items).toHaveLength(0);
    });

    it("should clean all bookings", () => {
        const bookingsStore = useBookingsStore();
        bookingsStore.add(sampleBooking);
        expect(bookingsStore.items).toHaveLength(1);

        bookingsStore.clean();
        expect(bookingsStore.items).toHaveLength(0);
    });

    it("hasBookingType returns true when any booking references the type", () => {
        const bookingsStore = useBookingsStore();
        bookingsStore.add(sampleBooking);

        expect(bookingsStore.hasBookingType(1)).toBe(true);
        expect(bookingsStore.hasBookingType(999)).toBe(false);
    });

    it("portfolioByStockId/investByStockId classify by cRole, not a fixed literal id", () => {
        const bookingsStore = useBookingsStore();
        // sampleBooking.cBookingTypeID is 1, deliberately NOT the account's own Buy id here,
        // to prove classification follows the passed-in bookingTypes list, not a global literal.
        bookingsStore.add({...sampleBooking, cBookingTypeID: 42});
        const bookingTypes = [{cID: 42, cName: "Buy", cAccountNumberID: 1, cRole: "buy" as const}];

        expect(bookingsStore.portfolioByStockId(1, bookingTypes)).toBe(10);
        expect(bookingsStore.investByStockId(1, bookingTypes)).toBe(1000);
    });

    // The per-stock getters read a by-stock grouping, built once per bookings
    // change instead of scanning every booking per call. It must follow adds,
    // a booking moved to another stock, and removals.
    it("per-stock getters follow bookings that are added, moved to another stock and removed", () => {
        const bookingsStore = useBookingsStore();
        const bookingTypes = [{cID: 42, cName: "Buy", cAccountNumberID: 1, cRole: "buy" as const}];
        bookingsStore.add({...sampleBooking, cID: 1, cBookingTypeID: 42, cStockID: 1});
        bookingsStore.add({...sampleBooking, cID: 2, cBookingTypeID: 42, cStockID: 2});

        expect(bookingsStore.portfolioByStockId(1, bookingTypes)).toBe(10);
        expect(bookingsStore.portfolioByStockId(2, bookingTypes)).toBe(10);

        bookingsStore.update({...sampleBooking, cID: 2, cBookingTypeID: 42, cStockID: 1});
        expect(bookingsStore.portfolioByStockId(1, bookingTypes)).toBe(20);
        expect(bookingsStore.hasStockID(2)).toBe(false);

        bookingsStore.remove(1);
        expect(bookingsStore.portfolioByStockId(1, bookingTypes)).toBe(10);
        expect(bookingsStore.hasStockID(1)).toBe(true);
    });

    describe("bookedYears / hasUndatedBookings", () => {
        // The read path never re-validates: databaseAdapter.getAccountRecords
        // returns raw IndexedDB rows, so a legacy row can carry any string here.
        // utcDate returns an Invalid Date for "" but THROWS for a non-empty,
        // non-ISO string, and bookedYears' Number.isFinite filter cannot catch a
        // throw — this computed drives ShowAccounting's year selector, so the
        // dialog failed to open at all.
        it("skips blank and malformed dates instead of throwing", () => {
            const bookingsStore = useBookingsStore();
            bookingsStore.add({...sampleBooking, cID: 1, cBookDate: "2024-01-01"});
            bookingsStore.add({...sampleBooking, cID: 2, cBookDate: "2023-05-05"});
            bookingsStore.add({...sampleBooking, cID: 3, cBookDate: ""});
            bookingsStore.add({...sampleBooking, cID: 4, cBookDate: "15.03.2024"});

            expect(() => bookingsStore.bookedYears).not.toThrow();
            expect(bookingsStore.bookedYears).toEqual(new Set([2024, 2023]));
        });

        it("reports undated bookings so the selector can offer them", () => {
            const bookingsStore = useBookingsStore();
            bookingsStore.add({...sampleBooking, cID: 1, cBookDate: "2024-01-01"});

            expect(bookingsStore.hasUndatedBookings).toBe(false);

            bookingsStore.add({...sampleBooking, cID: 2, cBookDate: ""});

            expect(bookingsStore.hasUndatedBookings).toBe(true);
        });
    });

    describe("realizedWinLoss", () => {
        const bookingTypes = [
            {cID: 1, cName: "Kauf", cRole: "buy" as const, cAccountNumberID: 1},
            {cID: 2, cName: "Verkauf", cRole: "sell" as const, cAccountNumberID: 1}
        ];

        it("sums FIFO trading gains for all years or one year, reactively", () => {
            const bookingsStore = useBookingsStore();
            bookingsStore.add({...sampleBooking, cID: 1, cDebit: 1000, cBookDate: "2023-01-01"});
            bookingsStore.add({
                ...sampleBooking, cID: 2, cBookingTypeID: 2, cCount: 5, cDebit: 0, cCredit: 600,
                cBookDate: "2024-01-01"
            });

            expect(bookingsStore.realizedWinLoss(bookingTypes)).toBe(100);
            expect(bookingsStore.realizedWinLoss(bookingTypes, 2024)).toBe(100);
            expect(bookingsStore.realizedWinLoss(bookingTypes, 2023)).toBe(0);

            bookingsStore.add({
                ...sampleBooking, cID: 3, cBookingTypeID: 2, cCount: 5, cDebit: 0, cCredit: 400,
                cBookDate: "2025-01-01"
            });

            expect(bookingsStore.realizedWinLoss(bookingTypes)).toBe(0);
            expect(bookingsStore.realizedWinLoss(bookingTypes, 2025)).toBe(-100);
        });
    });

    describe("keeps the newest-first date order the table renders", () => {
        const at = (cID: number, cBookDate: string): BookingDb => ({...sampleBooking, cID, cBookDate});

        // A session add used to be a plain prepend: a back-dated booking showed
        // at the top, above newer ones, until a reload re-sorted it.
        it("inserts a back-dated session add at its date position", () => {
            const bookingsStore = useBookingsStore();
            bookingsStore.add(at(2, "2025-03-01"), true);
            bookingsStore.add(at(1, "2025-01-01"), true);
            bookingsStore.add(at(3, "2024-06-01"), true);

            expect(bookingsStore.items.map((b) => b.cID)).toEqual([2, 1, 3]);
        });

        it("still puts the newest booking on top", () => {
            const bookingsStore = useBookingsStore();
            bookingsStore.add(at(1, "2025-01-01"), true);
            bookingsStore.add(at(2, "2025-01-01"), true);

            expect(bookingsStore.items.map((b) => b.cID)).toEqual([2, 1]);
        });

        it("moves a booking whose date an update changed", () => {
            const bookingsStore = useBookingsStore();
            bookingsStore.add(at(3, "2025-03-01"), true);
            bookingsStore.add(at(2, "2025-02-01"), true);
            bookingsStore.add(at(1, "2025-01-01"), true);

            bookingsStore.update(at(1, "2025-04-01"));

            expect(bookingsStore.items.map((b) => b.cID)).toEqual([1, 3, 2]);
            expect(bookingsStore.items[0].cBookDate).toBe("2025-04-01");
        });

        it("leaves an appended bulk load in its given order", () => {
            const bookingsStore = useBookingsStore();
            bookingsStore.add(at(1, "2024-01-01"));
            bookingsStore.add(at(2, "2025-01-01"));

            expect(bookingsStore.items.map((b) => b.cID)).toEqual([1, 2]);
        });
    });
});
