/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {BOOKING_TYPE_ROLE, CURRENCIES, DATE, INDEXED_DB, PORTFOLIO} from "@/domain/constants";
import {bookingFieldsForRole} from "@/domain/mapping/bookingFields";
import type {
    AccountDb,
    AccountStoreContract,
    BookingDb,
    BookingStoreContract,
    BookingTypeDb,
    BookingTypeStoreContract,
    ExchangeData,
    LastFxRate,
    NumberStringPair,
    RecordsDbData,
    SettingsStoreContract,
    StockDb,
    StockItem,
    StockRecord,
    StockStoreContract
} from "@/domain/types";
import {compareBookingsNewestFirst, compareIsoDateDesc, isValidISODate, log, round2, utcDate} from "@/domain/utils/utils";

/**
 * Resolves the `cID` of the current account's booking type for a given role
 * (buy/sell/dividend). Booking-type ids are a single, globally auto-incrementing
 * counter shared across every account (see `bookingTypes` IndexedDB store) — only
 * the role, not the id, is stable/meaningful per account.
 *
 * @param bookingTypes - The account's own booking types.
 * @param role - The role to resolve.
 * @returns The matching booking type's id, or `undefined` if the account has none.
 */
function resolveTypeIdByRole(
    bookingTypes: Pick<BookingTypeDb, "cID" | "cRole">[],
    role: BookingTypeDb["cRole"]
): number | undefined {
    return bookingTypes.find((t) => t.cRole === role)?.cID;
}

/**
 * The currency every monetary figure on screen is denominated in.
 *
 * One definition, because three different layers need the same answer and must
 * not drift: `useOnlineStockData` converts quotes into it, `currencySync`
 * formats with it, and `appAdapter` fetches the FX pairs for it. Deriving it
 * three times is how they would end up disagreeing — which is precisely the
 * class of bug this replaced, where the quote was converted to one currency and
 * the label printed another.
 *
 * The **active account's** `cCurrency` wins, because that is what the figures
 * actually are: booking amounts are stored as entered under that account, and a
 * quote is converted into it. `settings.currency` is only the fallback for when
 * no account is selected (a fresh install, or after deleting the last account),
 * where there are no account-scoped figures to label anyway.
 *
 * Note this is deliberately NOT derived from the UI locale. Language and
 * currency are independent properties of a user — someone can run an
 * English-language browser and hold euros — and binding them put every eurozone
 * user whose browser was not German onto USD. The locale still decides
 * *formatting* (separators, grouping, symbol placement), which is the part a
 * locale should own: `Intl.NumberFormat("en-US", {currency: "EUR"})` renders
 * `€1,234.56` and `de-DE` renders `1.234,56 €` — same amount, same currency.
 *
 * @param accounts - The accounts currently in the store.
 * @param activeAccountId - The selected account id, or the "none" sentinel.
 * @param fallbackCurrency - `settings.currency`, the app-level default.
 * @returns The ISO code to convert into and format with.
 */
export function resolveDisplayCurrency(
    accounts: Pick<AccountDb, "cID" | "cCurrency">[],
    activeAccountId: number,
    fallbackCurrency: string
): string {
    const active = accounts.find((entry) => entry.cID === activeAccountId);
    return active?.cCurrency || fallbackCurrency || CURRENCIES.EUR;
}

/**
 * Zeroes the stock/tax/soli/source-tax/fee/transaction-tax fields that don't
 * apply to a booking's resolved role, by the same `bookingFieldsForRole`
 * definition the booking form and `mapBookingFormToDb` use (which only runs
 * for form-entered bookings).
 * Used on the backup-import and rollback-restore paths, where a booking's raw
 * field values come from a JSON file rather than a role-aware form, so a
 * stray value left over from before the booking type's role changed (or from
 * a backup exported before roles existed) would otherwise be silently
 * imported and counted in calculateSumAllFees/Taxes/calculateTotalSum.
 *
 * @param booking - The booking record to sanitize.
 * @param bookingTypes - The account's own booking types, to resolve the booking's role.
 * @returns A copy of the booking with any role-inapplicable field zeroed.
 */
export function applyBookingRoleInvariants(
    booking: BookingDb,
    bookingTypes: Pick<BookingTypeDb, "cID" | "cRole">[]
): BookingDb {
    const fields = bookingFieldsForRole(
        bookingTypes.find((t) => t.cID === booking.cBookingTypeID)?.cRole
    );

    // cExDate is left as it is: unlike the form, an import has no default to
    // put in its place, and a stray ex-date is counted in no total.
    return {
        ...booking,
        cStockID: fields.stock ? booking.cStockID : 0,
        cCount: fields.stock ? booking.cCount : 0,
        cMarketPlace: fields.marketPlace ? booking.cMarketPlace : "",
        cSoli: fields.soli ? booking.cSoli : 0,
        cTax: fields.tax ? booking.cTax : 0,
        cSourceTax: fields.sourceTax ? booking.cSourceTax : 0,
        cFee: fields.fee ? booking.cFee : 0,
        cTransactionTax: fields.transactionTax ? booking.cTransactionTax : 0
    };
}

/**
 * Aggregates booking sums per type for a specific year.
 *
 * @param bookings - Array of bookings to aggregate.
 * @param bookingTypes - List of available booking types.
 * @param year - Optional target year for filtering.
 * @returns Array of objects containing sum (key) and type name (value).
 */
export function aggregateBookingsPerType(
    bookings: BookingDb[],
    bookingTypes: {
        cID: number;
        cName: string;
    }[],
    year?: number
): NumberStringPair[] {
    return bookingTypes.map((type) => {
        const sum = bookings
            .filter((entry) => {
                const matchType = entry.cBookingTypeID === type.cID;
                // Explicit `undefined` check rather than a truthiness test:
                // a falsy-but-supplied year (0) would otherwise silently mean
                // "all years". Year 0 is not reachable from a real ISO date,
                // but this is the same truthy-vs-nullish shape that rounds 9-11
                // found three times on `clearable` selects emitting `null`.
                const matchYear = year !== undefined
                    ? matchesBookingYear(entry, year)
                    : true;
                return matchType && matchYear;
            })
            .reduce((acc, entry) => acc + (entry.cCredit - entry.cDebit), 0);
        return {key: round2(sum), value: type.cName};
    });
}

/**
 * Calculates the total investment value still held in a stock (FIFO principle).
 *
 * @param bookings - Array of bookings.
 * @param stockId - ID of the stock.
 * @param bookingTypes - The account's own booking types (to resolve which id is "Buy").
 * @returns Total investment value.
 */
export function calculateInvestByStockId(
    bookings: BookingDb[],
    stockId: number,
    bookingTypes: Pick<BookingTypeDb, "cID" | "cRole">[]
): number {
    const rawPortfolio = calculatePortfolioByStockId(bookings, stockId, bookingTypes);
    // Match calculateTotalDepotValue: a quantity below MINIMUM_THRESHOLD counts
    // as sold out. That is a deliberate 0.1-share product tolerance, not float
    // residue (see PORTFOLIO in constants/core.ts).
    const totalPortfolio = rawPortfolio >= PORTFOLIO.MINIMUM_THRESHOLD ? rawPortfolio : 0;
    let runningCount = 0;

    const buyTypeId = resolveTypeIdByRole(bookingTypes, BOOKING_TYPE_ROLE.BUY);
    const total = bookings
        .filter(
            (entry) =>
                entry.cStockID === stockId &&
                entry.cBookingTypeID === buyTypeId
        )
        // compareIsoDateDesc, not a `new Date(...)` subtraction: a single booking with a
        // blank cBookDate made that subtraction return NaN, which left the sort
        // order arbitrary for EVERY lot — silently attributing the cost basis to
        // the wrong ones. See the comparator's own doc comment.
        //
        // `b.cID - a.cID` breaks same-day ties: the higher id is the newer lot,
        // so it is the one still held. Without it, same-day lots kept the array's
        // order, which differs by origin — loaded bookings arrive oldest-id-first,
        // ones added this session are prepended — so the invested amount (and
        // mChange with it) changed on reload. It also matches
        // getRealizedWinLossByStockId, which sells the lower id first.
        .sort(compareBookingsNewestFirst)
        .reduce((acc, entry) => {
            const prev = runningCount;
            runningCount += entry.cCount;
            if (prev >= totalPortfolio || entry.cCount === 0) return acc;
            const used = Math.min(entry.cCount, totalPortfolio - prev);
            return acc + (used / entry.cCount) * entry.cDebit;
        }, 0);

    return round2(total);
}

/**
 * Calculates the current portfolio quantity for a stock.
 *
 * @param bookings - Array of bookings.
 * @param stockId - ID of the stock.
 * @param bookingTypes - The account's own booking types (to resolve which ids are "Buy"/"Sell").
 * @returns Portfolio quantity.
 */
export function calculatePortfolioByStockId(
    bookings: BookingDb[],
    stockId: number,
    bookingTypes: Pick<BookingTypeDb, "cID" | "cRole">[]
): number {
    const buyTypeId = resolveTypeIdByRole(bookingTypes, BOOKING_TYPE_ROLE.BUY);
    const sellTypeId = resolveTypeIdByRole(bookingTypes, BOOKING_TYPE_ROLE.SELL);
    return bookings.reduce((acc, entry) => {
        if (entry.cStockID === stockId) {
            if (entry.cBookingTypeID === buyTypeId)
                return acc + entry.cCount;
            if (entry.cBookingTypeID === sellTypeId)
                return acc - entry.cCount;
        }
        return acc;
    }, 0);
}

/**
 * Retrieves all dividend bookings for a specific stock.
 *
 * @param bookings - Array of bookings.
 * @param stockId - ID of the stock.
 * @param bookingTypes - The account's own booking types (to resolve which id is "Dividend").
 * @returns A list of dividend entries containing id, exDate, and sum (credit).
 */
export function getDividendBookingsByStockId(
    bookings: BookingDb[],
    stockId: number,
    bookingTypes: Pick<BookingTypeDb, "cID" | "cRole">[]
): { id: number; exDate: string; sum: number }[] {
    const dividendTypeId = resolveTypeIdByRole(bookingTypes, BOOKING_TYPE_ROLE.DIVIDEND);
    return bookings
        .filter(
            (entry) =>
                entry.cStockID === stockId &&
                entry.cBookingTypeID === dividendTypeId
        )
        // Named `exDate`, not `year`: it carries the booking's full cExDate and
        // the column that renders it is labeled "Ex-date"/"Ex-Tag", so the old
        // name described neither the value nor its presentation.
        .map((entry) => ({id: entry.cID, exDate: entry.cExDate, sum: entry.cCredit}));
}

/**
 * One row of the per-company win/loss overview: a single SELL booking and the
 * price gain it realized.
 */
export interface RealizedWinLossEntry {
    /** The SELL booking's `cID`. */
    id: number;
    /** The SELL booking's `cBookDate` (raw ISO string; may be "" for a legacy row). */
    bookDate: string;
    /** Shares sold. */
    count: number;
    /** Sale proceeds (`cCredit`). */
    proceeds: number;
    /**
     * Proceeds minus the FIFO purchase cost of the shares sold, or `null` when
     * the earlier BUY bookings do not cover the sold quantity — there is no
     * cost basis to subtract, and assuming zero would report the whole sale as
     * profit.
     */
    winLoss: number | null;
}

/**
 * Realized price gain/loss per SELL booking of a stock (FIFO).
 *
 * Walks the stock's BUY and SELL bookings oldest-first; each SELL consumes the
 * oldest remaining BUY lots, and its gain is `cCredit` minus the consumed lots'
 * pro-rata `cDebit`. This is the same lot matching `calculateInvestByStockId`
 * assumes for the shares still held (it attributes the *newest* lots to the
 * open position, i.e. the oldest ones were sold first), so the two figures
 * agree.
 *
 * Price gain only: fees, taxes and soli live in their own booking fields and
 * are not part of `cDebit`/`cCredit`, so they are excluded here — matching the
 * stock table's "Kurs-Gewinn" column.
 *
 * Ordering ties: on the same date BUYs come before SELLs (a same-day buy and
 * sell is a day trade, not a short sale), then by `cID`. Undated legacy rows
 * sort as oldest via `compareIsoDateDesc`, never as `NaN`.
 *
 * @param bookings - Array of bookings.
 * @param stockId - ID of the stock.
 * @param bookingTypes - The account's own booking types (to resolve "Buy"/"Sell").
 * @returns One entry per SELL booking, newest first.
 */
export function getRealizedWinLossByStockId(
    bookings: BookingDb[],
    stockId: number,
    bookingTypes: Pick<BookingTypeDb, "cID" | "cRole">[]
): RealizedWinLossEntry[] {
    const buyTypeId = resolveTypeIdByRole(bookingTypes, BOOKING_TYPE_ROLE.BUY);
    const sellTypeId = resolveTypeIdByRole(bookingTypes, BOOKING_TYPE_ROLE.SELL);
    const isBuy = (entry: BookingDb): boolean => entry.cBookingTypeID === buyTypeId;
    const isSell = (entry: BookingDb): boolean => entry.cBookingTypeID === sellTypeId;

    const trades = sortTradesOldestFirst(
        bookings.filter((entry) => entry.cStockID === stockId && (isBuy(entry) || isSell(entry))),
        isSell
    );

    const lots: { count: number; costPerShare: number }[] = [];
    const result: RealizedWinLossEntry[] = [];

    for (const entry of trades) {
        if (isBuy(entry)) {
            if (entry.cCount > 0) {
                lots.push({count: entry.cCount, costPerShare: entry.cDebit / entry.cCount});
            }
            continue;
        }

        let remaining = entry.cCount;
        let cost = 0;
        while (remaining > 0 && lots.length > 0) {
            const lot = lots[0];
            const used = Math.min(lot.count, remaining);
            cost += used * lot.costPerShare;
            lot.count -= used;
            remaining -= used;
            // Discard the lot only once it is used up. This used to compare
            // against MINIMUM_THRESHOLD (0.1 shares), which threw away real
            // fractional remainders with their cost: Buy 1.05 for 105, Buy 1
            // for 200, Sell 1, Sell 1.05 for 315 showed +115 instead of +110,
            // because the 0.05 shares left in the first lot (cost 5) vanished.
            if (lot.count <= PORTFOLIO.FLOAT_EPSILON) lots.shift();
        }

        result.push({
            id: entry.cID,
            bookDate: entry.cBookDate,
            count: entry.cCount,
            proceeds: entry.cCredit,
            winLoss: remaining >= PORTFOLIO.MINIMUM_THRESHOLD
                ? null
                : round2(entry.cCredit - cost)
        });
    }

    return result.reverse();
}

/**
 * Realized price gain/loss from stock trading across every stock of the
 * account — the sum of `getRealizedWinLossByStockId`'s per-sale figures, so it
 * always agrees with the per-company win/loss dialogs.
 *
 * A sale is attributed to the year of its own `cBookDate`; the FIFO lot walk
 * itself always runs over the stock's full history, because a sale's cost
 * basis can come from purchases in earlier years. Sales with an unknown cost
 * basis (`winLoss === null`) are left out, as in ShowWinLoss.vue's total.
 *
 * @param bookings - Array of bookings.
 * @param bookingTypes - The account's own booking types (to resolve Buy/Sell ids).
 * @param year - A calendar year, `DATE.UNDATED_YEAR`, or omitted for all years.
 * @returns The realized gain (negative for a loss), rounded to two decimals.
 */
export function calculateRealizedWinLoss(
    bookings: BookingDb[],
    bookingTypes: Pick<BookingTypeDb, "cID" | "cRole">[],
    year?: number
): number {
    const sellTypeId = resolveTypeIdByRole(bookingTypes, BOOKING_TYPE_ROLE.SELL);
    const stockIds = new Set(
        bookings
            .filter((entry) => entry.cBookingTypeID === sellTypeId)
            .map((entry) => entry.cStockID)
    );

    let total = 0;
    for (const stockId of stockIds) {
        for (const sale of getRealizedWinLossByStockId(bookings, stockId, bookingTypes)) {
            if (sale.winLoss === null) continue;
            if (year !== undefined && !matchesBookingYear({cBookDate: sale.bookDate}, year)) continue;
            total += sale.winLoss;
        }
    }
    return round2(total);
}

/**
 * The trade order every lot-matching walk uses: oldest first, BUYs before SELLs
 * on the same date (a same-day buy and sell is a day trade, not a short sale),
 * then by `cID`. Undated legacy rows sort as oldest via `compareIsoDateDesc`.
 *
 * Shared by `getRealizedWinLossByStockId` and `findOversoldSaleIds` so the save
 * guard rejects exactly the sales the win/loss dialog would show as
 * "cost unknown" — two copies of the comparator could drift apart.
 */
function sortTradesOldestFirst(trades: BookingDb[], isSell: (_entry: BookingDb) => boolean): BookingDb[] {
    return [...trades].sort((a, b) =>
        compareIsoDateDesc(b.cBookDate, a.cBookDate)
        || Number(isSell(a)) - Number(isSell(b))
        || a.cID - b.cID
    );
}

/**
 * Finds the SELL bookings of a stock that sell more shares than are held at
 * that point — an oversell.
 *
 * An oversell has no valid cost basis: `getRealizedWinLossByStockId` reports
 * the sale as "cost unknown" and keeps later BUY lots whole, while
 * `calculateInvestByStockId` attributes the remaining holding to the newest
 * lots, so the two disagree on which shares are still held. The booking save
 * path uses this to refuse writes that would create one.
 *
 * Uses the same order as `getRealizedWinLossByStockId`, and tolerates an
 * oversell of less than `PORTFOLIO.MINIMUM_THRESHOLD` shares: a deliberate
 * 0.1-share product tolerance, not float residue (see PORTFOLIO in
 * constants/core.ts).
 *
 * @param bookings - Bookings to replay (any stock; filtered here).
 * @param stockId - ID of the stock.
 * @param bookingTypes - The account's own booking types (to resolve "Buy"/"Sell").
 * @returns The `cID`s of the oversold SELL bookings, oldest first; empty if none.
 */
export function findOversoldSaleIds(
    bookings: BookingDb[],
    stockId: number,
    bookingTypes: Pick<BookingTypeDb, "cID" | "cRole">[]
): number[] {
    const buyTypeId = resolveTypeIdByRole(bookingTypes, BOOKING_TYPE_ROLE.BUY);
    const sellTypeId = resolveTypeIdByRole(bookingTypes, BOOKING_TYPE_ROLE.SELL);
    if (sellTypeId === undefined) return [];
    const isBuy = (entry: BookingDb): boolean => entry.cBookingTypeID === buyTypeId;
    const isSell = (entry: BookingDb): boolean => entry.cBookingTypeID === sellTypeId;

    const trades = sortTradesOldestFirst(
        bookings.filter((entry) => entry.cStockID === stockId && (isBuy(entry) || isSell(entry))),
        isSell
    );

    const oversold: number[] = [];
    let held = 0;
    for (const entry of trades) {
        if (isBuy(entry)) {
            if (entry.cCount > 0) held += entry.cCount;
            continue;
        }
        if (entry.cCount - held >= PORTFOLIO.MINIMUM_THRESHOLD) oversold.push(entry.cID);
        held = Math.max(0, held - entry.cCount);
    }
    return oversold;
}

/**
 * Finds the stocks with at least one oversold SELL: a sale of more shares than
 * are held at its date (see `findOversoldSaleIds`).
 *
 * The add/update/delete usecases refuse to create one. This whole-database
 * form is for the two backup boundaries: the export refuses to write such
 * data, and the import refuses to load it, so an oversell can neither leave
 * nor enter the app through a backup file.
 *
 * Booking-type ids are global, so each stock is replayed with its own
 * account's types only.
 *
 * @returns The affected stocks, in input order; empty if none.
 */
export function findOversoldStocks(input: {
    bookings: BookingDb[];
    stocks: StockDb[];
    bookingTypes: BookingTypeDb[];
}): Pick<StockDb, "cID" | "cCompany">[] {
    const bookingsByStock = new Map<number, BookingDb[]>();
    for (const booking of input.bookings) {
        if (booking.cStockID <= 0) continue;
        const list = bookingsByStock.get(booking.cStockID);
        if (list) list.push(booking);
        else bookingsByStock.set(booking.cStockID, [booking]);
    }

    return input.stocks
        .filter((stock) => {
            const bookings = bookingsByStock.get(stock.cID);
            if (!bookings) return false;
            const types = input.bookingTypes.filter((t) => t.cAccountNumberID === stock.cAccountNumberID);
            return findOversoldSaleIds(bookings, stock.cID, types).length > 0;
        })
        .map(({cID, cCompany}) => ({cID, cCompany}));
}

/**
 * Total sum of all fees across all years.
 *
 * @param bookings - Array of bookings.
 * @returns Total fees.
 */
export function calculateSumAllFees(bookings: BookingDb[]): number {
    return sumAll(bookings, (entry) => -calculateEntryFees(entry));
}

/**
 * Total sum of all taxes across all years.
 *
 * @param bookings - Array of bookings.
 * @returns Total taxes.
 */
export function calculateSumAllTaxes(bookings: BookingDb[]): number {
    return sumAll(bookings, (entry) => -calculateEntryTaxes(entry));
}

/**
 * Calculates the sum of fees for a specific year.
 *
 * @param bookings - Array of bookings to filter and sum.
 * @param year - The target year.
 * @returns Total fees for the year.
 */
export function calculateSumFees(bookings: BookingDb[], year: number): number {
    return sumByYear(bookings, year, (entry) => -calculateEntryFees(entry));
}

/**
 * Calculates the sum of taxes for a specific year.
 *
 * @param bookings - Array of bookings to filter and sum.
 * @param year - The target year.
 * @returns Total taxes for the year.
 */
export function calculateSumTaxes(bookings: BookingDb[], year: number): number {
    return sumByYear(bookings, year, (entry) => -calculateEntryTaxes(entry));
}

/**
 * Calculates the total depot value for a list of stocks.
 *
 * @param stocks - Array of stocks.
 * @returns Total depot value.
 */
export function calculateTotalDepotValue(stocks: StockItem[]): number {
    const sum = stocks.reduce((acc, rec) => {
        if (rec.mPortfolio !== undefined && rec.mPortfolio >= PORTFOLIO.MINIMUM_THRESHOLD) {
            return acc + rec.mPortfolio * (rec.mValue ?? 0);
        }
        return acc;
    }, 0);
    return round2(sum);
}

/**
 * Calculates the total sum of bookings considering all taxes and fees.
 *
 * @param bookings - Array of bookings to sum.
 * @returns The total balance rounded to 2 decimal places.
 */
export function calculateTotalSum(bookings: BookingDb[]): number {
    if (bookings.length === 0) return 0;
    const sum = bookings.reduce((acc, entry) => {
        const fees = calculateEntryFees(entry);
        const taxes = calculateEntryTaxes(entry);
        return acc + (entry.cCredit - entry.cDebit) - (fees + taxes);
    }, 0);
    return round2(sum);
}

/**
 * Resolves the accounting summary's total, and whether its Taxes/Fees rows
 * should be shown at all.
 *
 * Gated on the figures themselves (non-zero), not on whether the account is
 * currently marked as a depot account. `cWithDepot` can be switched off on an
 * account that still carries Buy/Sell/Dividend booking types and fee/tax
 * -bearing bookings — turning it off deletes nothing, and a booking's fee/tax
 * fieldsets gate on the type's *role*, not on `cWithDepot`. So a
 * formerly-depot account can still accrue real, non-zero fees and taxes after
 * the toggle. Gating the rows on `isDepot` instead let a toggle change what
 * ShowAccounting's Sum showed without changing {@link calculateTotalSum}'s
 * balance (which subtracts fees+taxes unconditionally, for every account):
 * two totals for the same account, differing by every fee and tax ever
 * booked, with nothing on screen to explain the gap.
 *
 * @param finalSum - The sum of **every** booking-type row, Buy and Sell
 *   included. `ShowAccounting` splits those two out of its paginated body and
 *   pins them below it, but they are still displayed rows and still part of
 *   the total. Reading this as "the non-Buy/Sell rows" (which the wording
 *   here used to invite) and matching the call site to it would drop every
 *   purchase and sale from the sum, and break the identity below.
 *
 *   That identity is what makes the figure checkable: `aggregateBookingsPerType`
 *   yields `cCredit - cDebit` per type, so summing all types gives
 *   `Σ(cCredit - cDebit)`, and `taxes`/`fees` arrive already negated
 *   ({@link calculateSumTaxes}, {@link calculateSumFees}). `finalSum + taxes + fees`
 *   therefore reproduces {@link calculateTotalSum} exactly.
 * @param taxes - Total taxes for the selected period.
 * @param fees - Total fees for the selected period.
 * @returns Whether to show the Taxes/Fees rows, and the resulting total —
 *   `finalSum` alone when both are zero, otherwise `finalSum + taxes + fees`,
 *   so the total never disagrees with the sum of the rows actually shown.
 */
export function resolveAccountingTotal(
    finalSum: number,
    taxes: number,
    fees: number
): { showTaxesAndFees: boolean; total: number } {
    const showTaxesAndFees = taxes !== 0 || fees !== 0;
    return {
        showTaxesAndFees,
        total: showTaxesAndFees ? finalSum + taxes + fees : finalSum
    };
}

/**
 * Checks if a stock has any associated bookings.
 *
 * @param stockId - The ID of the stock to check.
 * @param bookings - The list of bookings to search through.
 * @returns True if at least one booking is associated with the stock.
 */
export function hasBookings(stockId: number, bookings: { cStockID: number }[]): boolean {
    return bookings.some((booking) => booking.cStockID === stockId);
}

/**
 * Builds the sentinel "no stock" row every account's stocks store must carry
 * (cID 0, faded out) so that stock-select dropdowns (e.g. BookingForm.vue's
 * stock picker) have a blank entry. Every path that populates the stocks
 * store from scratch must add this, not just the ones that go through
 * initializeRecords.
 *
 * @param activeAccountId - The account this placeholder belongs to.
 * @returns The placeholder stock row.
 */
export function createPlaceholderStock(activeAccountId: number): StockRecord {
    return {
        cID: 0,
        cISIN: "XX0000000000",
        cSymbol: "XXXOO0",
        cFadeOut: 1,
        cFirstPage: 0,
        cURL: "",
        cCompany: "",
        cMeetingDay: "",
        cQuarterDay: "",
        cAccountNumberID: activeAccountId,
        cAskDates: DATE.ISO
    };
}

/**
 * Orchestrates the initialization of all records stores with data from the database.
 *
 * @param storesDB - The raw data fetched from IndexedDB.
 * @param stores - The Pinia store instances to initialize.
 * @param messages - Localization messages for alerts.
 * @param removeAccounts - Whether the accounts store participates in this
 *        initialization. When `true` (the default) it is cleared and
 *        repopulated from `storesDB.accountsDB`; when `false` it is left
 *        untouched. The flag gates the **repopulate as well as the clear**:
 *        `accounts.add()` is a blind append with no upsert, so gating only the
 *        clear appended a second copy of every account — which then made
 *        `isDuplicateAccountIban` report every existing IBAN as taken and
 *        blocked account edits. The other three stores are always reloaded.
 */
export async function initializeRecords(
    storesDB: RecordsDbData,
    stores: {
        accounts: AccountStoreContract;
        bookings: BookingStoreContract;
        bookingTypes: BookingTypeStoreContract;
        stocks: StockStoreContract;
        settings: SettingsStoreContract;
    },
    messages: Record<string, string>,
    removeAccounts = true
): Promise<void> {
    // Clean stores
    if (removeAccounts) stores.accounts.clean();
    stores.bookings.clean();
    stores.bookingTypes.clean();
    stores.stocks.clean();

    // Bulk add to stores (normalize optional identifiers for uniform UI).
    // Gated on the same flag as the clean above — see the parameter doc.
    if (removeAccounts) {
        storesDB.accountsDB.forEach((a) =>
            stores.accounts.add({
                ...a,
                cIban: a.cIban ?? ""
            })
        );
    }
    storesDB.bookingTypesDB.forEach((bt) => stores.bookingTypes.add(bt));
    storesDB.stocksDB.forEach((s) =>
        stores.stocks.add(
            {
                ...s,
                cISIN: s.cISIN ?? "",
                cSymbol: s.cSymbol ?? "",
                ...INDEXED_DB.STORE.STOCK_MEMORY
            }
        )
    );
    storesDB.bookingsDB.forEach((b) => stores.bookings.add(b));

    // Sort bookings
    // Same NaN-comparator hazard as calculateInvestByStockId's FIFO sort: one
    // dateless booking used to scramble the whole table's order, not just its own
    // position.
    // `cID` breaks same-day ties (see compareBookingsNewestFirst): sorting by
    // date alone left same-day rows in IndexedDB key order, which is the
    // reverse of the order a session's own additions get.
    stores.bookings.items.sort(compareBookingsNewestFirst);

    // Add default stock entry
    stores.stocks.add(createPlaceholderStock(stores.settings.activeAccountId), true);

    // Check for empty accounts and log if necessary
    if (stores.accounts.items.length === 0) {
        log(
            "DOMAINS DomainLogic: initializeRecords",
            messages,
            "info"
        );
    }
}

/**
 * The net entry fee. `cFee` is already signed (positive = debit/cost,
 * negative = credit/refund) — see its doc comment on `BookingDb`.
 *
 * @param entry - The booking database entry.
 * @returns The calculated net entry fees.
 */
function calculateEntryFees(entry: BookingDb): number {
    return entry.cFee;
}

/**
 * The total entry taxes: tax + source tax + transaction tax + soli, each
 * already signed (positive = debit/cost, negative = credit/refund).
 *
 * @param entry - The booking database record.
 * @returns The total calculated tax value based on the provided entry data.
 */
function calculateEntryTaxes(entry: BookingDb): number {
    return entry.cTax + entry.cSourceTax + entry.cTransactionTax + entry.cSoli;
}

/**
 * Extracts the year from the booking date of a given booking entry.
 *
 * Guarded with `isValidISODate` rather than calling `utcDate` directly:
 * `utcDate` returns an Invalid Date for `""` but **throws** an AppError for a
 * non-empty, non-ISO string (`utils.ts`), and nothing re-validates on the read
 * path — `databaseAdapter.getAccountRecords` hands back raw `IDBIndex.getAll()`
 * rows, so a pre-existing row holding e.g. `"15.03.2024"` reaches here intact.
 * Unguarded, that threw out of `sumByYear`/`aggregateBookingsPerType` and took
 * down the whole accounting view. Degrading to `NaN` matches the blank-date
 * branch `utcDate` already documents, so both malformed shapes now behave
 * alike. Same treatment `useOnlineStockData.toTimestamp` gives the three stock
 * date columns; the booking date was the one that was missed.
 *
 * @param entry - An object containing the `cBookDate` property,
 *                which represents the booking date in string format.
 * @returns The year of `cBookDate`, or `NaN` if it is blank or malformed.
 */
function getBookingYear(entry: Pick<BookingDb, "cBookDate">): number {
    if (!isValidISODate(entry.cBookDate)) {
        return Number.NaN;
    }
    return utcDate(entry.cBookDate).getUTCFullYear();
}

/**
 * Whether a booking belongs to the requested year.
 *
 * Exists because `getBookingYear(entry) === year` cannot express "undated":
 * an undated booking's year is `NaN`, and `NaN === NaN` is false, so a direct
 * comparison excludes those rows from every year while `sumAll`/`calculateTotalSum`
 * keep counting them — the all-time figure then differs from the sum of the
 * per-year figures with nothing on screen to explain the gap.
 *
 * `DATE.UNDATED_YEAR` selects exactly that population.
 *
 * @param entry - The booking to test.
 * @param year - A calendar year, or `DATE.UNDATED_YEAR` for bookings with no
 *               usable `cBookDate`.
 * @returns Whether the booking falls in the requested year.
 */
function matchesBookingYear(entry: Pick<BookingDb, "cBookDate">, year: number): boolean {
    const bookingYear = getBookingYear(entry);

    return year === DATE.UNDATED_YEAR
        ? Number.isNaN(bookingYear)
        : bookingYear === year;
}

/**
 * Calculates the sum of a specified numeric value derived from each element
 * in an array of booking entries.
 *
 * @param bookings - An array of booking entries to be processed.
 * @param sumFn - A function that extracts or computes the numeric value
 *                           from each booking entry to be included in the sum.
 * @returns The total sum of all extracted numeric values, rounded to two decimal places.
 */
function sumAll(
    bookings: BookingDb[],
    sumFn: (_entry: BookingDb) => number
): number {
    const sum = bookings.reduce((acc, entry) => acc + sumFn(entry), 0);
    return round2(sum);
}

/**
 * Calculates the total sum of a specified property for bookings in a given year.
 *
 * @param bookings - An array of booking entries to process.
 * @param year - The year for which bookings should be considered.
 * @param sumFn - A function that takes a booking entry as input and returns the numeric value to sum.
 * @returns The total sum of the specified property for bookings in the given year.
 */
function sumByYear(
    bookings: BookingDb[],
    year: number,
    sumFn: (_entry: BookingDb) => number
): number {
    const sum = bookings
        .filter((entry) => matchesBookingYear(entry, year))
        .reduce((acc, entry) => acc + sumFn(entry), 0);
    return round2(sum);
}
/** Days after the last export before the app reminds the user to export again. */
export const BACKUP_REMINDER_DAYS = 30;

/**
 * Whether the app should remind the user to export a backup.
 *
 * All accounts, bookings and stocks live only in the browser profile; losing
 * the profile or removing the extension loses them. So with data present, the
 * app reminds when no export was ever made (`lastExport` 0) or the last one is
 * at least {@link BACKUP_REMINDER_DAYS} days old. With no data there is nothing
 * to protect yet.
 *
 * @param lastExport - Epoch ms of the last export, 0 for never.
 * @param now - Current epoch ms.
 * @param hasData - Whether any account exists.
 */
export function isBackupReminderDue(lastExport: number, now: number, hasData: boolean): boolean {
    if (!hasData) return false;
    if (!Number.isFinite(lastExport) || lastExport <= 0) return true;
    return now - lastExport >= BACKUP_REMINDER_DAYS * 86_400_000;
}

/** A currency pair code as the FX fetch uses it, e.g. "EURUSD". */
const FX_PAIR = /^[A-Z]{6}$/;

function isUsableRate(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Reads remembered FX rates from storage, dropping anything malformed.
 *
 * The value comes from `browser.storage.local`, which the user or an old
 * version may have left in any shape; a bad entry must not become a divisor.
 *
 * @param raw - The stored value of `BROWSER_STORAGE.LAST_FX_RATES`.
 * @returns Valid entries only, keyed by pair.
 */
export function readLastFxRates(raw: unknown): Record<string, LastFxRate> {
    const result: Record<string, LastFxRate> = {};
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return result;
    for (const [pair, entry] of Object.entries(raw)) {
        if (!FX_PAIR.test(pair) || typeof entry !== "object" || entry === null) continue;
        const {rate, at} = entry as Record<string, unknown>;
        if (isUsableRate(rate) && typeof at === "number" && Number.isFinite(at)) {
            result[pair] = {rate, at};
        }
    }
    return result;
}

/**
 * Adds freshly fetched rates to the remembered ones.
 *
 * @param cache - The rates remembered so far; not modified.
 * @param fetched - Rates that just arrived.
 * @param now - Current epoch ms, recorded as their fetch time.
 * @returns A new map; unusable fetched values are ignored.
 */
export function rememberFxRates(
    cache: Readonly<Record<string, LastFxRate>>,
    fetched: readonly ExchangeData[],
    now: number
): Record<string, LastFxRate> {
    const next = {...cache};
    for (const {key, value} of fetched) {
        if (FX_PAIR.test(key) && isUsableRate(value)) {
            next[key] = {rate: value, at: now};
        }
    }
    return next;
}

/**
 * Picks remembered rates to stand in for pairs whose fetch failed.
 *
 * Only exact pair matches are used: a rate is never borrowed from another
 * pair, so it is always the right currency for the display currency that
 * asked for it. A rate older than `maxAgeMs` is not used.
 *
 * @param cache - The remembered rates.
 * @param pairs - The pairs that are missing.
 * @param now - Current epoch ms.
 * @param maxAgeMs - The oldest a rate may be.
 * @returns The usable rates, with their fetch times.
 */
export function fallbackFxRates(
    cache: Readonly<Record<string, LastFxRate>>,
    pairs: readonly string[],
    now: number,
    maxAgeMs: number
): Array<ExchangeData & { at: number }> {
    const result: Array<ExchangeData & { at: number }> = [];
    for (const pair of pairs) {
        const entry = cache[pair];
        if (entry && now - entry.at <= maxAgeMs) {
            result.push({key: pair, value: entry.rate, at: entry.at});
        }
    }
    return result;
}
