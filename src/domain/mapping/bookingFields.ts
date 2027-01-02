/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {BOOKING_TYPE_ROLE, type BookingTypeRoleType} from "@/domain/constants";

/** Which of a booking's role-dependent fields apply to a booking type role. */
export type BookingFieldSet = {
    /** Company and share count. */
    stock: boolean;
    exDate: boolean;
    marketPlace: boolean;
    fee: boolean;
    tax: boolean;
    soli: boolean;
    sourceTax: boolean;
    transactionTax: boolean;
};

/** The side of a booking's amount. */
export type AmountSide = "credit" | "debit";

/**
 * The only side the amount of a booking of this role may be on, `undefined` when both are allowed.
 *
 * The invested amount and the realized gain read the debit of a purchase and the credit of a sale, so
 * an amount on the other side would count as 0. A dividend may be on either side: the bank can take
 * one back.
 */
export function amountSideForRole(role: BookingTypeRoleType | undefined): AmountSide | undefined {
    if (role === BOOKING_TYPE_ROLE.BUY) return "debit";
    if (role === BOOKING_TYPE_ROLE.SELL) return "credit";
    return undefined;
}

/** Whether the booking has an amount on the side its role does not allow. No amount at all is fine. */
export function isAmountOnWrongSide(
    role: BookingTypeRoleType | undefined,
    amount: { cCredit: number; cDebit: number }
): boolean {
    const side = amountSideForRole(role);
    if (side === undefined) return false;
    return (side === "debit" ? amount.cCredit : amount.cDebit) !== 0;
}

/**
 * The one definition of which fields a booking of this role has.
 *
 * Both sides read it: `BookingForm.vue` shows exactly these fields, and
 * `mapBookingFormToDb` keeps exactly these and zeroes the rest. That pairing is
 * what makes a role change safe: a field hidden by switching the booking type
 * is also cleared, not just hidden, so a stale value cannot be saved and
 * counted in the fee/tax totals.
 *
 * An unknown role (no booking type selected, or one not in the account) has
 * none of them.
 */
export function bookingFieldsForRole(role: BookingTypeRoleType | undefined): BookingFieldSet {
    const buy = role === BOOKING_TYPE_ROLE.BUY;
    const sell = role === BOOKING_TYPE_ROLE.SELL;
    const dividend = role === BOOKING_TYPE_ROLE.DIVIDEND;
    return {
        stock: buy || sell || dividend,
        exDate: dividend,
        marketPlace: buy || sell,
        fee: buy || sell,
        tax: sell || dividend,
        soli: sell || dividend,
        sourceTax: sell || dividend,
        transactionTax: buy
    };
}
