/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import * as DomainValidators from "@/domain/validation/validators";
import * as DomainUtils from "@/domain/utils/utils";

describe("DomainValidators: normalizeDate behavior", () => {
    it("returns an empty string for invalid date input instead of the current day", () => {
        const logSpy = vi.spyOn(DomainUtils, "log").mockImplementation(() => {
        });

        const booking = DomainValidators.validateBooking({
            cID: 1,
            cBookDate: "not-a-date",
            cExDate: Number.NaN
        });

        expect(booking.cBookDate).toBe("");
        expect(booking.cExDate).toBe("");
        expect(logSpy).toHaveBeenCalled();
    });

    it("keeps valid ISO date and converts valid numeric timestamp", () => {
        const timestamp = Date.UTC(2026, 0, 2);
        const booking = DomainValidators.validateBooking({
            cID: 1,
            cBookDate: "2026-01-03",
            cExDate: timestamp
        });

        expect(booking.cBookDate).toBe("2026-01-03");
        expect(booking.cExDate).toBe("2026-01-02");
    });
});

describe("DomainValidators: validateBooking signed tax/fee fields (schema 30)", () => {
    it("passes through the current single-field shape", () => {
        const booking = DomainValidators.validateBooking({
            cID: 1,
            cSoli: -5,
            cTax: 12,
            cFee: 3,
            cSourceTax: 0,
            cTransactionTax: -2
        });

        expect(booking.cSoli).toBe(-5);
        expect(booking.cTax).toBe(12);
        expect(booking.cFee).toBe(3);
        expect(booking.cSourceTax).toBe(0);
        expect(booking.cTransactionTax).toBe(-2);
    });

    it("reads an absent field as 0", () => {
        expect(DomainValidators.validateBooking({cID: 1}).cFee).toBe(0);
    });
});

describe("DomainValidators: validateBookingType cRole handling", () => {
    it("passes through an explicit valid cRole", () => {
        const bookingType = DomainValidators.validateBookingType({
            cID: 104,
            cName: "Whatever",
            cAccountNumberID: 1,
            cRole: "sell"
        });

        expect(bookingType.cRole).toBe("sell");
    });

    // No guessing from the name or id any more: the import rejects a booking
    // type without a valid role, and forms always set one.
    it.each([
        ["missing", undefined],
        ["unknown", "not-a-real-role"]
    ])("uses 'other' for a %s cRole, even with a default label as name", (_label, cRole) => {
        const bookingType = DomainValidators.validateBookingType({
            cID: 1,
            cName: "Stock purchase",
            cAccountNumberID: 1,
            cRole
        });

        expect(bookingType.cRole).toBe("other");
    });
});

describe("DomainValidators: validateAccount cCurrency normalization", () => {
    it("defaults to EUR when the field is absent", () => {
        expect(DomainValidators.validateAccount({cID: 1, cSwift: "S"}).cCurrency).toBe("EUR");
    });

    it("keeps a supported code and uppercases it", () => {
        expect(DomainValidators.validateAccount({cID: 1, cCurrency: "usd"}).cCurrency).toBe("USD");
    });

    // Coerced rather than stored: the divisor chain in useOnlineStockData only
    // has a rate for EUR and USD, so persisting e.g. CHF would produce an
    // account whose quotes silently pass through unconverted.
    it("coerces an unsupported currency to EUR rather than storing it", () => {
        expect(DomainValidators.validateAccount({cID: 1, cCurrency: "CHF"}).cCurrency).toBe("EUR");
    });

    it("coerces a non-string to EUR", () => {
        expect(DomainValidators.validateAccount({cID: 1, cCurrency: 42}).cCurrency).toBe("EUR");
    });
});
