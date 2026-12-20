/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The rows of the accounting dialog (`ShowAccounting.vue`): which booking
 * types are paginated, which are pinned below, and how each is styled. Pure,
 * so it is tested directly; moved out of the component in W14 step 2. Not a
 * `use*` composable: it holds no reactive state.
 */

import {BOOKING_TYPE_ROLE, COMPONENTS, DATE} from "@/domain/constants";
import {resolveAccountingTotal} from "@/domain/logic";
import type {AccountEntry, BookingTypeDb, NumberStringPair} from "@/domain/types";

/**
 * `category-highlight` (style.css) — a translucent background wash on the
 * category cell, not a text color. An earlier `text-info` attempt (Vuetify's
 * per-theme `info` semantic color as text) read fine on paper but not on
 * screen: `info` was only ever measured against each theme's *surface*, not
 * against the *body-text* color every other cell already renders in, and on
 * `ocean`/`meadow` those two land close enough to be indistinguishable. See
 * style.css's comment on `.category-highlight` for the measured contrast
 * numbers and the reasoning. Applied to the category (name) column only.
 */
export const HIGHLIGHT_NAME_CLASS = "category-highlight";

const redIfNegative = (value: number): string => (value < 0 ? "color-red" : "");

/**
 * The year selector's ids, "All Years" first and then newest first.
 *
 * The undated entry is only offered when such bookings exist, so the selector
 * gains an entry that is always non-empty rather than a permanent row reading
 * 0.00. Without it, bookings with no usable cBookDate are counted by "All
 * Years" but by no calendar year, and `bookedYears` cannot list them — their
 * year is NaN, which its own Number.isFinite filter drops. The dialog then
 * shows a total that no selection reproduces.
 */
export function accountingYearIds(bookedYears: Iterable<number>, hasUndatedBookings: boolean): number[] {
    const years = [
        COMPONENTS.DIALOGS.SHOW_ACCOUNTING.ALL_YEARS_ID,
        // Newest first, explicitly: a Set iterates in insertion order, which is
        // the bookings array's order — not reliably date order for every caller.
        ...Array.from(bookedYears).sort((a, b) => b - a)
    ];
    if (hasUndatedBookings) {
        years.push(DATE.UNDATED_YEAR);
    }
    return years;
}

/**
 * True for the "All Years" selection. The year select is `clearable`, which
 * emits `null` (not `undefined`) when cleared — treat that the same as "All
 * Years" instead of falling through to the per-year branch, where
 * aggregateBookingsPerType's truthy year check would silently return all-time
 * sums, while sumTaxes/sumFees's strict `=== year` equality would silently
 * return 0, producing a mismatched, wrong total.
 */
export function isAllYears(year: number | null): year is null | typeof COMPONENTS.DIALOGS.SHOW_ACCOUNTING.ALL_YEARS_ID {
    return year === COMPONENTS.DIALOGS.SHOW_ACCOUNTING.ALL_YEARS_ID || year === null;
}

export type AccountingRowsInput = {
    /** Per booking type, in the same order as `bookingTypes` (aggregateBookingsPerType maps 1:1). */
    sums: NumberStringPair[];
    bookingTypes: Pick<BookingTypeDb, "cRole">[];
    taxes: number;
    fees: number;
    /** Realized trading gain/loss, or `null` when the account has no sales at all. */
    winLoss: number | null;
    labels: { fees: string; taxes: string; sum: string; winLoss: string };
};

/**
 * Splits the accounting figures into the paginated rows and the rows pinned
 * below them.
 *
 * `entries`: the per-booking-type rows — excluding the account's Buy and Sell
 * types, which are pinned at the end instead — sorted alphabetically by name.
 * This is what the table paginates.
 *
 * The Sum row (plus, for a depot account, Taxes and Fees) used to be appended to
 * this same array, so they were paginated with the data. With more booking types
 * than fit on a page at `settings.sumsPerPage` (default 11), the total moved to
 * the last page: the first page of an accounting summary showed figures with no
 * total, and the last showed a total with no context. The two depot rows made it
 * worse by consuming 2 of the 11 slots on page 1 while the total they contribute
 * to sat elsewhere. They now live in `summary`, rendered in the table's
 * `body.append` slot so they are visible on every page.
 *
 * `summary`: the account's Buy/Sell rows, plus (for a depot account) Taxes and
 * Fees, plus the Sum row, plus the win/loss row — in that order. Buy, Sell,
 * Fees and Taxes carry {@link HIGHLIGHT_NAME_CLASS} on their category cell so
 * they stand out as the rows always found at the end of the table, whichever
 * page is showing.
 *
 * Summary ids continue past the entries' range so the two sets never collide —
 * they are rendered separately now, but the hidden id cell still shows them and
 * a duplicate would be confusing.
 */
export function buildAccountingRows(input: AccountingRowsInput): {
    entries: AccountEntry[];
    summary: AccountEntry[];
} {
    const {sums, bookingTypes, taxes, fees, winLoss, labels} = input;
    // aggregateBookingsPerType maps 1:1 over the `bookingTypes` array it is
    // given (same store, same order, both here and in accounting.ts), so
    // index `i` into `sums` always corresponds to index `i` into
    // `bookingTypes`.
    const roleAt = (i: number): string => bookingTypes[i]?.cRole ?? BOOKING_TYPE_ROLE.OTHER;
    const isBuyOrSell = (i: number): boolean =>
        roleAt(i) === BOOKING_TYPE_ROLE.BUY || roleAt(i) === BOOKING_TYPE_ROLE.SELL;

    const entries = sums
        .map((entry, i): AccountEntry & { pinned: boolean } => ({
            id: i,
            name: entry.value,
            sum: entry.key,
            nameClass: "",
            sumClass: redIfNegative(entry.key),
            pinned: isBuyOrSell(i)
        }))
        .filter((entry) => !entry.pinned)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(({pinned: _pinned, ...entry}): AccountEntry => entry);

    const finalSum = sums.reduce((acc, entry) => acc + entry.key, 0);

    const summary: Omit<AccountEntry, "id">[] = [BOOKING_TYPE_ROLE.BUY, BOOKING_TYPE_ROLE.SELL]
        .flatMap((role) => sums.filter((_entry, i) => roleAt(i) === role))
        .map((entry) => ({
            name: entry.value,
            sum: entry.key,
            nameClass: HIGHLIGHT_NAME_CLASS,
            sumClass: redIfNegative(entry.key)
        }));

    // See resolveAccountingTotal's doc comment for why this is gated on the
    // figures themselves rather than on `records.isDepot`.
    const {showTaxesAndFees, total} = resolveAccountingTotal(finalSum, taxes, fees);

    if (showTaxesAndFees) {
        // By sign like every other row. Fees and taxes are signed the way
        // resolveAccountingTotal adds them (a cost is negative), so a net refund
        // is positive and used to be shown in red regardless.
        summary.push({name: labels.fees, sum: fees, nameClass: HIGHLIGHT_NAME_CLASS, sumClass: redIfNegative(fees)});
        summary.push({name: labels.taxes, sum: taxes, nameClass: HIGHLIGHT_NAME_CLASS, sumClass: redIfNegative(taxes)});
    }
    summary.push({
        name: labels.sum,
        sum: total,
        nameClass: "font-weight-bold",
        // Bold always; red too when negative — the same rule the entries
        // apply per row, just missing here before.
        sumClass: total < 0 ? "font-weight-bold color-red" : "font-weight-bold"
    });

    // Informational, not a booking sum: it is not part of the clearing-account
    // total above, so it comes after that row. Shown only for an account that
    // has sales at all (any year), so a plain bank account gets no 0.00 row,
    // while a depot keeps the row in every year selection.
    if (winLoss !== null) {
        summary.push({
            name: labels.winLoss,
            sum: winLoss,
            nameClass: HIGHLIGHT_NAME_CLASS,
            sumClass: redIfNegative(winLoss)
        });
    }

    return {
        entries,
        summary: summary.map((entry, i): AccountEntry => ({id: sums.length + i, ...entry}))
    };
}
