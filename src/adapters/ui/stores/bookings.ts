/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {defineStore} from "pinia";
import {computed, ref} from "vue";

import {
    aggregateBookingsPerType,
    calculateInvestByStockId,
    calculatePortfolioByStockId,
    calculateRealizedWinLoss,
    calculateSumAllFees,
    calculateSumAllTaxes,
    calculateSumFees,
    calculateSumTaxes,
    calculateTotalSum,
    getDividendBookingsByStockId,
    getRealizedWinLossByStockId
} from "@/domain/logic";
import type {BookingDb, BookingTypeDb} from "@/domain/types";
import {compareBookingsNewestFirst, isValidISODate, log, utcDate} from "@/domain/utils/utils";

/**
 * Pinia store managing financial booking records.
 * Provides computed aggregations for portfolio balances, fees, and taxes.
 *
 * @module stores/bookings
 * @returns Reactive booking state, computed aggregations,
 * and methods to mutate and enrich booking records.
 */
export const useBookingsStore = defineStore("bookings", function () {
    /** All financial booking records. */
    const items = ref<BookingDb[]>([]);

    /**
     * Inserts an item into the item array, either at the beginning or the end, based on prepended parameter.
     *
     * @param item - The item to insert into the array.
     * @param prepend - Determines the position of the insertion; if true, the item is added at the beginning, otherwise at the end.
     */
    function insertItem(item: BookingDb, prepend: boolean): void {
        items.value = prepend ? [item, ...items.value] : [...items.value, item];
    }

    /**
     * Replaces an item in the item collection with a new item based on the specified ID.
     *
     * @param id - The ID of the item to be replaced.
     * @param next - The new item to replace the existing item.
     */
    function replaceItemById(id: number, next: BookingDb): void {
        const index = getIndexById.value(id);
        if (index === -1) {
            return;
        }
        const newItems = [...items.value];
        newItems[index] = next;
        items.value = newItems;
    }

    /** Resolves the index of a booking in the collection. */
    const getIndexById = computed(() => (ident: number): number => {
        return items.value.findIndex((entry: BookingDb) => entry.cID === ident);
    });

    // `getItemById` (the throwing counterpart to `getById`) and `getTextById`
    // were removed here: neither had a single consumer in `src/` or `tests/`.
    // The throwing variant existed in all three record stores and nothing ever
    // used any of them — every real lookup site (`UpdateBooking`, `UpdateStock`,
    // `UpdateAccount`, `BookingTypeForm`, `useMenu.openLink`) reaches for the
    // nullable `getById` and writes its own guard, because each needs to do
    // something specific on a miss rather than throw. Re-adding a fail-closed
    // accessor is fine if a caller ever wants one; re-adding it speculatively is
    // what produced three unused copies.

    /** Retrieves a booking record by its ID. */
    const getById = computed(() => (ident: number): BookingDb | null => {
        const booking = items.value.find((entry: BookingDb) => entry.cID === ident);
        return booking ? booking : null;
    });

    /**
     * Total balance of all bookings.
     *
     * A plain computed value — same reasoning as `portfolio.sumDepot`: the
     * computed-returning-a-zero-argument-function shape is the idiom for
     * *parameterized* getters in this codebase, and applying it to a getter with
     * no parameters only disables the memoization. Both feed always-mounted app
     * bar chips, so both used to recompute on every re-render of that bar rather
     * than when their inputs changed.
     */
    const sumBookings = computed((): number => {
        return calculateTotalSum(items.value);
    });

    /** Checks if any bookings exist for a specific booking type. */
    const hasBookingType = computed(() => (ident: number): boolean => {
        return items.value.some((entry: BookingDb) => entry.cBookingTypeID === ident);
    });

    /**
     * The bookings grouped by stock id, each group in `items` order.
     *
     * Built once per bookings change. `portfolio.active` calls the three
     * per-stock getters below for every active stock, and it re-evaluates
     * whenever any stock field changes — every quote write — so each call used
     * to scan the whole booking history: O(stocks × bookings) per quote
     * refresh. A group keeps the bookings' relative order, so the FIFO
     * calculations give the same result on it as on the full list.
     */
    const bookingsByStockId = computed((): Map<number, BookingDb[]> => {
        const groups = new Map<number, BookingDb[]>();
        for (const entry of items.value) {
            const group = groups.get(entry.cStockID);
            if (group) group.push(entry);
            else groups.set(entry.cStockID, [entry]);
        }
        return groups;
    });

    const bookingsOfStock = (ident: number): BookingDb[] => bookingsByStockId.value.get(ident) ?? [];

    /** Checks if any bookings are associated with a specific stock. */
    const hasStockID = computed(() => (ident: number): boolean => {
        return bookingsByStockId.value.has(ident);
    });

    /**
     * Sum of fees for a specific year.
     *
     * @param y - The target year (e.g., 2026).
     * @returns The aggregated fee sum for that year.
     */
    const sumFees = computed(() => (y: number) => {
        return calculateSumFees(items.value, y);
    });

    /**
     * Sum of taxes for a specific year.
     *
     * @param y - The target year (e.g., 2026).
     * @returns The aggregated tax sum for that year.
     */
    const sumTaxes = computed(() => (y: number) => {
        return calculateSumTaxes(items.value, y);
    });

    /** Total sum of all fees across all years. */
    const sumAllFees = computed(() => {
        return calculateSumAllFees(items.value);
    });

    /** Total sum of all taxes across all years. */
    const sumAllTaxes = computed(() => {
        return calculateSumAllTaxes(items.value);
    });

    /**
     * Aggregated booking sums per type for a specific year.
     *
     * @param y - The target year to aggregate.
     * @param bookingTypes - Booking type definitions.
     * @returns An array of per-type aggregates for the given year.
     */
    const sumBookingsPerTypeAndYear = computed(() => (bookingTypes: BookingTypeDb[], y: number) => {
        return aggregateBookingsPerType(items.value, bookingTypes, y);
    });

    /**
     * Total aggregated booking sums per type.
     *
     * @param bookingTypes - Booking type definitions.
     */
    const sumBookingsPerType = computed(() => (bookingTypes: BookingTypeDb[]) => {
        return aggregateBookingsPerType(items.value, bookingTypes);
    });

    /**
     * Calculates the current portfolio quantity for a stock (FIFO principle).
     *
     * @param ident - The stock ID.
     * @param bookingTypes - The account's own booking types (to resolve Buy/Sell ids).
     * @returns The quantity currently held.
     */
    const portfolioByStockId = computed(() => (ident: number, bookingTypes: BookingTypeDb[]) => {
        return calculatePortfolioByStockId(bookingsOfStock(ident), ident, bookingTypes);
    });

    /**
     * Calculates the total investment value still held in a stock (FIFO principle).
     *
     * @param ident - The stock ID.
     * @param bookingTypes - The account's own booking types (to resolve the Buy id).
     * @returns The total invested amount currently bound to the position.
     */
    const investByStockId = computed(() => (ident: number, bookingTypes: BookingTypeDb[]) => {
        return calculateInvestByStockId(bookingsOfStock(ident), ident, bookingTypes);
    });

    /**
     * Retrieves all dividend bookings for a specific stock.
     *
     * @param ident - The stock ID.
     * @param bookingTypes - The account's own booking types (to resolve the Dividend id).
     * @returns A list of dividend entries containing id, year (ex-date), and sum (credit).
     */
    const dividendsByStockId = computed(() => (ident: number, bookingTypes: BookingTypeDb[]) => {
        return getDividendBookingsByStockId(items.value, ident, bookingTypes);
    });

    /**
     * Realized price gain/loss per SELL booking of a specific stock (FIFO).
     *
     * @param ident - The stock ID.
     * @param bookingTypes - The account's own booking types (to resolve Buy/Sell ids).
     * @returns One entry per SELL booking, newest first — see `getRealizedWinLossByStockId`.
     */
    const winLossByStockId = computed(() => (ident: number, bookingTypes: BookingTypeDb[]) => {
        return getRealizedWinLossByStockId(items.value, ident, bookingTypes);
    });

    /**
     * Realized price gain/loss from stock trading over all stocks (FIFO).
     *
     * @param bookingTypes - The account's own booking types (to resolve Buy/Sell ids).
     * @param y - A calendar year, `DATE.UNDATED_YEAR`, or omitted for all years.
     * @returns The summed gain (negative for a loss) — see `calculateRealizedWinLoss`.
     */
    const realizedWinLoss = computed(() => (bookingTypes: BookingTypeDb[], y?: number) => {
        return calculateRealizedWinLoss(items.value, bookingTypes, y);
    });

    /**
     * Set of all years that have at least one booking.
     *
     * `isValidISODate` first: the `Number.isFinite` filter below catches the
     * `NaN` that `utcDate("")` yields, but it cannot catch a **throw**, and
     * `utcDate` throws an AppError on a non-empty, non-ISO string. Read-path
     * rows are never re-validated (`databaseAdapter.getAccountRecords` returns
     * raw IndexedDB rows), so a legacy row like `"15.03.2024"` reached this
     * computed and threw out of it — and this computed's only consumer is
     * ShowAccounting's year selector, so the dialog failed to open at all for a
     * database every other view rendered fine.
     */
    const bookedYears = computed(() => {
        const years = items.value
            .filter((entry: BookingDb) => isValidISODate(entry.cBookDate))
            .map((entry: BookingDb) => utcDate(entry.cBookDate).getUTCFullYear())
            .filter((y) => Number.isFinite(y));
        return new Set(years);
    });

    /**
     * Whether any booking has no usable `cBookDate`.
     *
     * Drives the "Undated" entry in ShowAccounting's year selector. Such
     * bookings are counted by the all-time totals but by no calendar year, so
     * without that entry the dialog shows an "All Years" figure none of its own
     * year selections can reproduce, and nothing accounts for the difference.
     */
    const hasUndatedBookings = computed(() =>
        items.value.some((entry: BookingDb) => !isValidISODate(entry.cBookDate))
    );

    /**
     * Adds a booking to the store.
     *
     * @param booking - Booking record to add.
     * @param prepend - Insert at the booking's newest-first position (a session
     *   add) rather than appending (a bulk load, sorted once afterwards by
     *   `initializeRecords`). The name is kept for the port's uniform
     *   `add(item, prepend)` signature.
     */
    function add(booking: BookingDb, prepend: boolean = false): void {
        log("STORES bookings: add");
        if (prepend) {
            insertSorted(booking);
            return;
        }
        insertItem(booking, false);
    }

    /**
     * Inserts a booking at its newest-first position (compareBookingsNewestFirst).
     *
     * The bookings table has no sortable headers and renders this array as is,
     * so the array order IS the displayed order. A session add used to be a
     * plain prepend whatever its date: a back-dated booking showed at the top,
     * above newer ones, until a reload re-sorted it. Places the booking before
     * the first row that sorts after it; with the newest date and highest id
     * that is index 0, so the common case is unchanged.
     */
    function insertSorted(booking: BookingDb): void {
        const index = items.value.findIndex((entry) => compareBookingsNewestFirst(booking, entry) < 0);
        const next = [...items.value];
        next.splice(index === -1 ? next.length : index, 0, booking);
        items.value = next;
    }

    /**
     * Updates an existing booking.
     *
     * @param booking - Updated booking data.
     */
    function update(booking: BookingDb): void {
        log("STORES bookings: update");
        const current = items.value.find((entry) => entry.cID === booking.cID);
        if (current && current.cBookDate !== booking.cBookDate) {
            // A changed date moves the row: it used to stay where it was, out of
            // date order until the next reload.
            items.value = items.value.filter((entry) => entry.cID !== booking.cID);
            insertSorted({...booking});
            return;
        }
        replaceItemById(booking.cID, {...booking});
    }

    /**
     * Removes a booking by ID.
     *
     * @param ident - Booking ID to remove.
     */
    function remove(ident: number): void {
        log("STORES bookings: remove", ident, "info");
        items.value = items.value.filter((entry) => entry.cID !== ident);
    }

    /**
     * Clears all bookings.
     */
    function clean(): void {
        log("STORES bookings: clean");
        items.value = [];
    }

    return {
        items,
        bookedYears,
        hasUndatedBookings,
        getById,
        getIndexById,
        sumBookings,
        sumFees,
        sumTaxes,
        sumAllFees,
        sumAllTaxes,
        sumBookingsPerTypeAndYear,
        sumBookingsPerType,
        hasBookingType,
        hasStockID,
        portfolioByStockId,
        investByStockId,
        dividendsByStockId,
        winLossByStockId,
        realizedWinLoss,
        add,
        update,
        remove,
        clean
    };
});

log("STORES bookings");
