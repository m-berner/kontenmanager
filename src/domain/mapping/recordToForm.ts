/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The inverse of `formMapper.ts`: a stored record as the form that edits it.
 * The Update dialogs load a record through these. They used to do it inline,
 * each by hand, so nothing checked that a record survives the trip into the
 * form and back unchanged; `recordToForm.test.ts` now does (W14 step 2).
 */

import {CURRENCIES, DATE} from "@/domain/constants";
import type {
    AccountFormData,
    AccountRecord,
    BookingDb,
    BookingFormData,
    StockFormData,
    StockRecord
} from "@/domain/types";

/**
 * Splits a signed tax/fee field into the form's two inputs. The mapper
 * collapses them as `debit - credit`, so a positive value is a debit (cost)
 * and a negative one a credit (refund).
 */
function asPair(value: number): { credit: number; debit: number } {
    return {credit: value < 0 ? -value : 0, debit: value > 0 ? value : 0};
}

export function bookingToFormData(booking: BookingDb): BookingFormData {
    const sourceTax = asPair(booking.cSourceTax);
    const transactionTax = asPair(booking.cTransactionTax);
    const tax = asPair(booking.cTax);
    const fee = asPair(booking.cFee);
    const soli = asPair(booking.cSoli);

    return {
        id: booking.cID,
        selected: booking.cBookingTypeID || -1,
        bookDate: booking.cBookDate,
        debit: booking.cDebit,
        credit: booking.cCredit,
        description: booking.cDescription,
        // The mapper writes DATE.ISO ("1970-01-01") as a placeholder cExDate for
        // every non-dividend booking (the field means nothing for those roles, and
        // the DB column is non-nullable) — the exact inverse of that sentinel
        // belongs here. Copying it back verbatim let it pre-fill the Ex-date field
        // the moment a booking is retyped to Dividend: the field only renders
        // `v-if="fields.exDate"`, so `isoDateRules`' required check never sees a
        // blank value to reject, and the booking could be saved with an ex-date of
        // 1 Jan 1970 nobody actually entered. On add, the field starts blank and
        // the same rule correctly forces a real date.
        exDate: booking.cExDate === DATE.ISO ? "" : booking.cExDate,
        count: booking.cCount,
        stockId: booking.cStockID,
        sourceTaxCredit: sourceTax.credit,
        sourceTaxDebit: sourceTax.debit,
        transactionTaxCredit: transactionTax.credit,
        transactionTaxDebit: transactionTax.debit,
        taxCredit: tax.credit,
        taxDebit: tax.debit,
        feeCredit: fee.credit,
        feeDebit: fee.debit,
        soliCredit: soli.credit,
        soliDebit: soli.debit,
        marketPlace: booking.cMarketPlace
    };
}

/** Takes a validated record (as the store holds them), whose ISIN and symbol are always strings. */
export function stockToFormData(stock: StockRecord): StockFormData {
    return {
        id: stock.cID,
        isin: stock.cISIN.toUpperCase().replace(/\s/g, ""),
        company: stock.cCompany,
        symbol: stock.cSymbol,
        meetingDay: stock.cMeetingDay,
        quarterDay: stock.cQuarterDay,
        // Converted rather than copied: the DB columns are 1/0 while the form
        // fields are booleans bound to `v-checkbox`. The dialogs used to copy
        // with `Object.assign<T, U>`, which returns `T & U` and does not check
        // assignability into `T`, so the raw number was silently accepted by
        // TypeScript and left the field holding a number until the first click
        // replaced it with a boolean.
        fadeOut: stock.cFadeOut === 1,
        firstPage: stock.cFirstPage === 1,
        url: stock.cURL,
        askDates: stock.cAskDates
    };
}

/** Takes a validated record (as the store holds them), whose IBAN is always a string. */
export function accountToFormData(account: AccountRecord): AccountFormData {
    return {
        id: account.cID,
        swift: account.cSwift,
        iban: account.cIban,
        logoUrl: account.cLogoUrl,
        withDepot: account.cWithDepot,
        // `?? EUR` even though `cCurrency` is declared required: schema migration 29
        // stamps it onto every stored row, but a row that predates the migration in
        // some other way (a handwritten record, a test double) would otherwise put
        // `undefined` into the select and render it blank.
        currency: account.cCurrency ?? CURRENCIES.EUR
    };
}
