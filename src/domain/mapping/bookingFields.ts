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

/**
 * The one definition of which fields a booking of this role has.
 *
 * Both sides read it: `BookingForm.vue` shows exactly these fields, and
 * `mapBookingFormToDb` keeps exactly these and zeroes the rest. That pairing is
 * what makes a role change safe: a field hidden by switching the booking type
 * is also cleared, not just hidden. Otherwise a stale value from the previous
 * type's now-invisible field would still be saved and counted in the fee/tax
 * totals. The two used to carry their own copies of these rules, kept in step
 * by a comment (W14 step 2).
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
