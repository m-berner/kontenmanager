/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";

const mapStockForm = vi.fn().mockReturnValue({mapped: "stock"});
const mapAccountForm = vi.fn().mockReturnValue({mapped: "account"});
const mapBookingForm = vi.fn().mockReturnValue({mapped: "booking"});
const mapBookingTypeForm = vi.fn().mockReturnValue({mapped: "bookingType"});

vi.mock("@/domain/mapping/formMapper", () => ({
    formMapper: () => ({mapStockForm, mapAccountForm, mapBookingForm, mapBookingTypeForm})
}));

import {
    creditDebitPair,
    createAccountFormManager,
    createBookingFormManager,
    createBookingTypeFormManager,
    createStockFormManager,
    useAccountForm,
    useBookingForm,
    useBookingTypeForm,
    useStockForm
} from "@/adapters/ui/composables/useForms";

describe("useForms", () => {
    describe("createStockFormManager", () => {
        it("starts with the documented default field values", () => {
            const {stockFormData} = createStockFormManager();
            expect(stockFormData.id).toBe(-1);
            expect(stockFormData.isin).toBe("");
            // `boolean`, matching the v-checkbox that writes it, rather than the
            // `1 | 0` the DB column uses. The literal union was the most precise
            // declaration in StockFormData and the only one nothing upheld:
            // Vuetify's v-model prop is typed `any`, so a click assigned
            // true/false unchecked, and UpdateStock's Object.assign copied a
            // widened `number` off StockDb. `mapStockFormToDb` converts with
            // `data.fadeOut ? 1 : 0`, so the mapper is where 1/0 is produced.
            expect(stockFormData.fadeOut).toBe(false);
            expect(stockFormData.firstPage).toBe(false);
        });

        it("reset() restores the form to its initial values after mutation", () => {
            const {stockFormData, reset} = createStockFormManager();
            stockFormData.isin = "US1234567890";
            stockFormData.company = "Test Inc.";

            reset();

            expect(stockFormData.isin).toBe("");
            expect(stockFormData.company).toBe("");
        });

        it("mapStockFormToDb forwards the current form data and accountId to the mapper", () => {
            const {stockFormData, mapStockFormToDb} = createStockFormManager();
            stockFormData.isin = "US1234567890";

            const result = mapStockFormToDb(7);

            expect(mapStockForm).toHaveBeenCalledWith(
                expect.objectContaining({isin: "US1234567890"}),
                7
            );
            expect(result).toEqual({mapped: "stock"});
        });
    });

    describe("createAccountFormManager", () => {
        it("mapAccountFormToDb forwards the current form data to the mapper", () => {
            const {accountFormData, mapAccountFormToDb} = createAccountFormManager();
            accountFormData.iban = "DE1234567890";

            mapAccountFormToDb();

            expect(mapAccountForm).toHaveBeenCalledWith(
                expect.objectContaining({iban: "DE1234567890"})
            );
        });
    });

    describe("createBookingFormManager", () => {
        it("mapBookingFormToDb forwards form data, accountId, and the default ISO date", () => {
            const {bookingFormData, mapBookingFormToDb} = createBookingFormManager();
            bookingFormData.description = "Test booking";

            mapBookingFormToDb(3, "2026-01-01", []);

            expect(mapBookingForm).toHaveBeenCalledWith(
                expect.objectContaining({description: "Test booking"}),
                3,
                "2026-01-01",
                []
            );
        });
    });

    describe("createBookingTypeFormManager", () => {
        it("starts with a null id (distinguishes add from update) and role 'other'", () => {
            const {bookingTypeFormData} = createBookingTypeFormManager();
            expect(bookingTypeFormData.id).toBeNull();
            expect(bookingTypeFormData.role).toBe("other");
        });

        it("mapBookingTypeFormToDb forwards form data and accountId to the mapper", () => {
            const {bookingTypeFormData, mapBookingTypeFormToDb} = createBookingTypeFormManager();
            bookingTypeFormData.name = "Buy";

            mapBookingTypeFormToDb(5);

            expect(mapBookingTypeForm).toHaveBeenCalledWith(
                expect.objectContaining({name: "Buy"}),
                5
            );
        });
    });

    describe("useXForm() without a preceding provide*FormManager()", () => {
        it("useStockForm throws a descriptive error", () => {
            expect(() => useStockForm()).toThrow(/StockFormManager/);
        });

        it("useAccountForm throws a descriptive error", () => {
            expect(() => useAccountForm()).toThrow(/AccountFormManager/);
        });

        it("useBookingForm throws a descriptive error", () => {
            expect(() => useBookingForm()).toThrow(/BookingFormManager/);
        });

        it("useBookingTypeForm throws a descriptive error", () => {
            expect(() => useBookingTypeForm()).toThrow(/BookingTypeFormManager/);
        });
    });
});

describe("creditDebitPair", () => {
    it.each([
        ["", "credit", "debit"],
        ["fee", "feeCredit", "feeDebit"],
        ["transactionTax", "transactionTaxCredit", "transactionTaxDebit"]
    ] as const)("reads and writes the %j pair", (prefix, creditKey, debitKey) => {
        const {bookingFormData} = createBookingFormManager();
        const model = creditDebitPair(bookingFormData, prefix);

        model.value = {credit: 3, debit: 0};
        expect([bookingFormData[creditKey], bookingFormData[debitKey]]).toEqual([3, 0]);

        bookingFormData[creditKey] = 0;
        bookingFormData[debitKey] = 7;
        expect(model.value).toEqual({credit: 0, debit: 7});
    });

    it("leaves the other pairs alone", () => {
        const {bookingFormData} = createBookingFormManager();

        creditDebitPair(bookingFormData, "tax").value = {credit: 1, debit: 2};

        expect([bookingFormData.soliCredit, bookingFormData.soliDebit, bookingFormData.credit]).toEqual([0, 0, 0]);
    });
});
