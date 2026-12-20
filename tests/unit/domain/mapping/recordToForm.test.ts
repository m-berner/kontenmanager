/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Round trips: a stored record, loaded into its Update dialog's form and saved
 * unchanged, must come back as the same record. Each direction has its own
 * tests; this is what checks that the two agree.
 */

import {describe, expect, it} from "vitest";

import {BOOKING_TYPE_ROLE, DATE} from "@/domain/constants";
import {formMapper} from "@/domain/mapping/formMapper";
import {accountToFormData, bookingToFormData, stockToFormData} from "@/domain/mapping/recordToForm";
import type {BookingDb} from "@/domain/types";
import {makeAccountDb, makeBookingDb, makeStockDb} from "@test/usecases";

const {mapBookingForm, mapStockForm, mapAccountForm} = formMapper();

const ACCOUNT = 3;
const bookingTypes = [
    {cID: 1, cRole: BOOKING_TYPE_ROLE.BUY},
    {cID: 2, cRole: BOOKING_TYPE_ROLE.SELL},
    {cID: 3, cRole: BOOKING_TYPE_ROLE.DIVIDEND},
    {cID: 4, cRole: BOOKING_TYPE_ROLE.OTHER}
];

const roundTrip = (booking: BookingDb) =>
    mapBookingForm(bookingToFormData(booking), ACCOUNT, DATE.ISO, bookingTypes);

describe("bookingToFormData round trip", () => {
    const base = {cAccountNumberID: ACCOUNT, cBookDate: "2024-03-01", cDescription: "note"};

    it.each([
        ["a buy with fee and transaction tax", makeBookingDb({
            ...base, cID: 11, cBookingTypeID: 1, cStockID: 5, cCount: 10, cDebit: 1000,
            cFee: 4.9, cTransactionTax: 1.2, cMarketPlace: "XETRA", cExDate: DATE.ISO
        })],
        ["a sell with taxes, soli and a fee refund", makeBookingDb({
            ...base, cID: 12, cBookingTypeID: 2, cStockID: 5, cCount: 2.5, cCredit: 520,
            cTax: 12.5, cSoli: 0.69, cSourceTax: 3, cFee: -1.5, cMarketPlace: "Tradegate", cExDate: DATE.ISO
        })],
        ["a dividend with an ex-date and a tax refund", makeBookingDb({
            ...base, cID: 13, cBookingTypeID: 3, cStockID: 5, cCount: 10, cCredit: 42,
            cTax: -2, cSourceTax: 6.3, cExDate: "2024-02-20"
        })],
        ["a plain deposit", makeBookingDb({
            ...base, cID: 14, cBookingTypeID: 4, cCredit: 250, cExDate: DATE.ISO
        })]
    ])("%s comes back unchanged", (_label, booking) => {
        expect(roundTrip(booking)).toEqual(booking);
    });

    it("shows the ex-date placeholder of a non-dividend as an empty field", () => {
        const form = bookingToFormData(makeBookingDb({cBookingTypeID: 1, cExDate: DATE.ISO}));

        expect(form.exDate).toBe("");
    });

    it("splits a signed field into the form's credit and debit", () => {
        const form = bookingToFormData(makeBookingDb({cFee: -1.5, cTax: 12.5}));

        expect([form.feeCredit, form.feeDebit, form.taxCredit, form.taxDebit]).toEqual([1.5, 0, 0, 12.5]);
    });

    it("shows a booking without a type as no selection", () => {
        expect(bookingToFormData(makeBookingDb({cBookingTypeID: 0})).selected).toBe(-1);
    });
});

describe("stockToFormData round trip", () => {
    it("comes back unchanged", () => {
        const stock = makeStockDb({
            cID: 5, cISIN: "DE0007164600", cCompany: "SAP SE", cSymbol: "SAP", cAccountNumberID: ACCOUNT,
            cMeetingDay: "2024-05-15", cQuarterDay: "2024-04-22", cFadeOut: 1, cFirstPage: 0,
            cURL: "https://www.sap.com", cAskDates: "2024-03-01"
        });

        expect(mapStockForm(stockToFormData(stock), ACCOUNT)).toEqual(stock);
    });

    it("turns the 1/0 flags into the checkboxes' booleans", () => {
        const form = stockToFormData(makeStockDb({cFadeOut: 0, cFirstPage: 1}));

        expect([form.fadeOut, form.firstPage]).toEqual([false, true]);
    });

    it("normalizes a spaced, lowercase ISIN", () => {
        expect(stockToFormData(makeStockDb({cISIN: "de 0007 1646 00"})).isin).toBe("DE0007164600");
    });
});

describe("accountToFormData round trip", () => {
    it("comes back unchanged", () => {
        const account = makeAccountDb({
            cID: ACCOUNT, cSwift: "BYLADEM1001", cIban: "DE02120300000000202051",
            cLogoUrl: "https://example.org/logo.png", cWithDepot: true, cCurrency: "USD"
        });

        expect(mapAccountForm(accountToFormData(account))).toEqual(account);
    });

    it("falls back to EUR for a record without a currency", () => {
        const account = {...makeAccountDb(), cCurrency: undefined} as unknown as Parameters<typeof accountToFormData>[0];

        expect(accountToFormData(account).currency).toBe("EUR");
    });
});
