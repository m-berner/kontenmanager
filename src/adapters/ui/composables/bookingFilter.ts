/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Period and booking-type filter of `HomeContent`'s bookings table.
 *
 * Applied to the rows before the table gets them, not as another Vuetify
 * filter: those are combined with OR (see `bookingSearch.ts`), while the text
 * search must narrow down what this filter leaves.
 */

import type {BookingDb} from "@/domain/types";
import {isValidISODate} from "@/domain/utils/utils";

export interface BookingFilter {
    /** First day (ISO, included); blank for no limit. */
    from: string;
    /** Last day (ISO, included); blank for no limit. */
    to: string;
    /** Booking type ids; empty for all types. */
    typeIds: readonly number[];
}

/** A date field that is blank or still being typed sets no limit. */
const limitOf = (iso: string): string => (isValidISODate(iso) ? iso : "");

/** Whether both limits are set and the first day is after the last one. */
export function isPeriodReversed({from, to}: Pick<BookingFilter, "from" | "to">): boolean {
    const [first, last] = [limitOf(from), limitOf(to)];
    return first !== "" && last !== "" && first > last;
}

/**
 * The bookings within the period and of the given types, in their given order.
 * A booking without a valid date is in no period, so any limit leaves it out.
 */
export function filterBookings(bookings: BookingDb[], filter: BookingFilter): BookingDb[] {
    const from = limitOf(filter.from);
    const to = limitOf(filter.to);
    const types = new Set(filter.typeIds);
    const hasPeriod = from !== "" || to !== "";
    if (!hasPeriod && types.size === 0) return bookings;

    return bookings.filter(({cBookDate, cBookingTypeID}) => {
        if (types.size > 0 && !types.has(cBookingTypeID)) return false;
        if (!hasPeriod) return true;
        // Valid ISO dates sort as text.
        return isValidISODate(cBookDate) &&
            (from === "" || cBookDate >= from) &&
            (to === "" || cBookDate <= to);
    });
}
