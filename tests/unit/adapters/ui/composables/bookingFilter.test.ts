/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";

import {type BookingFilter, filterBookings, isPeriodReversed} from "@/adapters/ui/composables/bookingFilter";
import {makeBookingDb} from "@test/usecases";

const bookings = [
    makeBookingDb({cID: 4, cBookDate: "2025-01-01", cBookingTypeID: 1}),
    makeBookingDb({cID: 3, cBookDate: "2024-12-31", cBookingTypeID: 2}),
    makeBookingDb({cID: 2, cBookDate: "2024-01-01", cBookingTypeID: 1}),
    makeBookingDb({cID: 1, cBookDate: "", cBookingTypeID: 1})
];
const ids = (filter: Partial<BookingFilter>) =>
    filterBookings(bookings, {from: "", to: "", typeIds: [], ...filter}).map((b) => b.cID);

describe("filterBookings", () => {
    it.each([
        ["no filter keeps all, also undated ones", {}, [4, 3, 2, 1]],
        ["both days of the period are included", {from: "2024-01-01", to: "2024-12-31"}, [3, 2]],
        ["only a first day", {from: "2024-12-31"}, [4, 3]],
        ["only a last day, without undated bookings", {to: "2024-12-31"}, [3, 2]],
        ["one type", {typeIds: [1]}, [4, 2, 1]],
        ["several types", {typeIds: [1, 2]}, [4, 3, 2, 1]],
        ["period and type together", {from: "2024-01-01", to: "2024-12-31", typeIds: [1]}, [2]],
        ["an invalid date sets no limit", {from: "2024-02-31"}, [4, 3, 2, 1]],
        ["a reversed period matches nothing", {from: "2025-01-01", to: "2024-01-01"}, []]
    ])("%s", (_name, filter, expected) => {
        expect(ids(filter)).toEqual(expected);
    });
});

describe("isPeriodReversed", () => {
    it.each([
        ["2025-01-01", "2024-01-01", true],
        ["2024-01-01", "2024-01-01", false],
        ["2025-01-01", "", false],
        ["", "2024-01-01", false]
    ])("from %j to %j: %s", (from, to, expected) => {
        expect(isPeriodReversed({from, to})).toBe(expected);
    });
});
