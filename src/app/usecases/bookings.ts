/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import type {PersistDeps, SettingsPort} from "@/app/usecases/ports";
import {type AtomicWritePort, insertWithOriginalIds, undoConflict} from "@/app/usecases/restore";

import {ERROR_CATEGORY, INDEXED_DB} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {findOversoldSaleIds, isStockHeld} from "@/domain/logic";
import {isAmountOnWrongSide} from "@/domain/mapping/bookingFields";
import type {BookingDb} from "@/domain/types";
import {isPlausibleBookingDate} from "@/domain/utils/utils";

export type AddBookingUsecaseDeps = PersistDeps;

export type RemoveBookingUsecaseDeps = PersistDeps;

export type UpdateBookingUsecaseDeps = PersistDeps;

export type RestoreBookingUsecaseDeps = PersistDeps & AtomicWritePort & {
    settings: Pick<SettingsPort, "activeAccountId">;
};

/**
 * Stand-in `cID` for a booking that is not saved yet. IndexedDB auto-increment
 * gives the new record the highest id, so on a same-day tie it sorts after
 * every existing booking, which is what this value reproduces.
 */
const UNSAVED_BOOKING_ID = Number.MAX_SAFE_INTEGER;

/**
 * Refuses a write that would make a stock oversold: a SELL of more shares than are held at its date.
 * Such a sale has no cost basis, and the win/loss dialog and the invested amount then disagree on
 * which shares are still held (see `findOversoldSaleIds`).
 *
 * Only a sale that becomes oversold *because of this write* is refused. One that is already oversold
 * does not block the write, or the user could not edit the very bookings needed to repair it.
 *
 * Checks every stock the write touches: the booking's stock and, when the stored version sat on
 * another stock, that one too (moving a BUY away can oversell a later SELL there). Reads from the
 * repositories, not the store.
 *
 * @param deps - Persistence deps.
 * @param change - What the write does: `next` is the booking as it will be
 *   saved (`UNSAVED_BOOKING_ID` for a new one) or `null` for a delete;
 *   `previous` is the stored version, `null` on an add.
 * @param errorCode - The message to reject with (save vs. delete wording).
 */
async function assertNoNewOversell(
    deps: PersistDeps,
    change: { next: BookingDb | null; previous: BookingDb | null },
    errorCode: "xx_oversold_sale" | "xx_oversold_delete"
): Promise<void> {
    const {next, previous} = change;
    const accountId = next?.cAccountNumberID ?? previous?.cAccountNumberID ?? 0;
    const changedId = next?.cID ?? previous?.cID;
    const stockIds = new Set([next?.cStockID ?? 0, previous?.cStockID ?? 0].filter((id) => id > 0));
    if (stockIds.size === 0) return;

    const bookingTypes = await deps.repositories.bookingTypes.findByAccount(accountId);

    for (const stockId of stockIds) {
        const before = await deps.repositories.bookings.findByStock(stockId);
        const after = before.filter((b) => b.cID !== changedId);
        if (next) after.push(next);
        const alreadyOversold = new Set(findOversoldSaleIds(before, stockId, bookingTypes));
        if (findOversoldSaleIds(after, stockId, bookingTypes).some((id) => !alreadyOversold.has(id))) {
            throw appError(
                errorCode,
                ERROR_CATEGORY.VALIDATION,
                true,
                {entity: "booking", stockId}
            );
        }
    }
}

/**
 * Shows the hidden companies again that hold shares after a booking write: the depot value counts only
 * the companies shown. `updateStockUsecase` refuses to hide one that holds shares.
 *
 * Runs before the booking is written. If that write then fails, a company without shares is shown,
 * which is harmless; the other way around, held shares would be missing from the depot value.
 *
 * @param change - What the write does, as in `assertNoNewOversell`.
 */
async function showHeldStocks(
    deps: PersistDeps,
    change: { next: BookingDb | null; previous: BookingDb | null }
): Promise<void> {
    const {next, previous} = change;
    const changedId = next?.cID ?? previous?.cID;
    const stockIds = new Set([next?.cStockID ?? 0, previous?.cStockID ?? 0].filter((id) => id > 0));

    for (const stockId of stockIds) {
        const stock = await deps.repositories.stocks.findById(stockId);
        if (stock?.cFadeOut !== 1) continue;
        const after = (await deps.repositories.bookings.findByStock(stockId)).filter((b) => b.cID !== changedId);
        if (next) after.push(next);
        const bookingTypes = await deps.repositories.bookingTypes.findByAccount(stock.cAccountNumberID);
        if (!isStockHeld(after, stockId, bookingTypes)) continue;

        const shown = {...stock, cFadeOut: 0};
        await deps.repositories.stocks.save(shown);
        deps.records.stocks.update(shown);
    }
}

/**
 * Which record a booking refers to does not exist, or `null` when both do.
 * `cStockID` 0 means "no stock" and is not looked up.
 */
async function findMissingReference(
    deps: PersistDeps,
    booking: Pick<BookingDb, "cBookingTypeID" | "cStockID">
): Promise<"booking type" | "stock" | null> {
    if (!(await deps.repositories.bookingTypes.findById(booking.cBookingTypeID))) {
        return "booking type";
    }
    if (booking.cStockID !== 0 && !(await deps.repositories.stocks.findById(booking.cStockID))) {
        return "stock";
    }
    return null;
}

/**
 * Refuses to save a booking whose booking type or stock does not exist. One
 * such booking makes the export refuse the whole database. The forms offer only
 * existing records, so this guards against other callers.
 */
async function assertReferencesExist(
    deps: PersistDeps,
    booking: Pick<BookingDb, "cBookingTypeID" | "cStockID">
): Promise<void> {
    const missing = await findMissingReference(deps, booking);
    if (missing) {
        throw appError(
            "xx_missing_record",
            ERROR_CATEGORY.VALIDATION,
            true,
            {entity: "booking", missing}
        );
    }
}

/**
 * Refuses a purchase with a credit amount and a sale with a debit amount. The calculations would read
 * its amount as 0 and show a wrong invested amount or gain (see `amountSideForRole`).
 */
async function assertAmountSide(
    deps: PersistDeps,
    booking: Pick<BookingDb, "cBookingTypeID" | "cCredit" | "cDebit">
): Promise<void> {
    const bookingType = await deps.repositories.bookingTypes.findById(booking.cBookingTypeID);
    if (isAmountOnWrongSide(bookingType?.cRole, booking)) {
        throw appError(
            "xx_wrong_amount_side",
            ERROR_CATEGORY.VALIDATION,
            true,
            {entity: "booking"}
        );
    }
}

export async function addBookingUsecase(
    deps: AddBookingUsecaseDeps,
    input: {
        bookingData: Omit<BookingDb, "cID">;
    }
): Promise<{ id: number }> {
    // Every booking belongs to an account; `cAccountNumberID` carries the active account id as of
    // form-mapping time, so a non-positive one means no account was selected and saving would create a
    // record no account view can reach.
    //
    // exportDatabaseUsecase refuses to write ANYTHING while such an orphan exists, and no UI can
    // remove it. validateBooking doesn't catch this: it warns only for exactly 0, not for -1.
    if (!Number.isInteger(input.bookingData.cAccountNumberID) || input.bookingData.cAccountNumberID <= 0) {
        throw appError(
            "xx_no_active_account",
            ERROR_CATEGORY.VALIDATION,
            true,
            {entity: "booking"}
        );
    }

    // `validateBooking` will not stop a blank date: its `normalizeDate` maps a
    // missing or malformed value to `""` on purpose, to avoid silently dating
    // the record "today". That is the right call for an import, where the
    // alternative is inventing data. But on the add path there is a user at a
    // form who can supply the real date, and a booking that reaches the store
    // undated is counted by the all-time totals while belonging to no year.
    // Reject it here so the only undated bookings in a database are ones that
    // arrived with a backup the user explicitly confirmed importing — the one
    // remaining path, and the one place the question is asked.
    if (!isPlausibleBookingDate(input.bookingData.cBookDate)) {
        throw appError(
            "xx_blank_book_date",
            ERROR_CATEGORY.VALIDATION,
            true,
            {entity: "booking"}
        );
    }

    await assertReferencesExist(deps, input.bookingData);
    await assertAmountSide(deps, input.bookingData);
    const change = {next: {...input.bookingData, cID: UNSAVED_BOOKING_ID}, previous: null};
    await assertNoNewOversell(deps, change, "xx_oversold_sale");
    await showHeldStocks(deps, change);

    const addBookingID = await deps.repositories.bookings.save(input.bookingData);

    if (addBookingID === INDEXED_DB.INVALID_ID) {
        throw appError(
            ERROR_DEFINITIONS.SERVICES.DATABASE.BASE.B.CODE,
            ERROR_CATEGORY.DATABASE,
            true,
            {entity: "booking"}
        );
    }

    deps.records.bookings.add({...input.bookingData, cID: addBookingID}, true);
    // Deliberately no `resetTeleport()` here, unlike the other write usecases:
    // AddBooking.vue keeps its dialog open after a save and just clears the
    // form, because bookings are typically entered several at a time.
    //
    // A new booking changes the stock's holdings (mPortfolio), the secondary
    // sort key behind stock paging.
    deps.runtime.clearStocksPages();
    return {id: addBookingID};
}

/**
 * Deletes one booking.
 *
 * @returns The booking as it was stored, for an undo
 *   (`restoreBookingUsecase`); `null` when it was already gone.
 */
export async function removeBookingUsecase(
    deps: RemoveBookingUsecaseDeps,
    input: { bookingId: number }
): Promise<{ deleted: BookingDb | null }> {
    const stored = await deps.repositories.bookings.findById(input.bookingId);
    // Deleting a BUY can leave a later SELL selling shares that were never
    // bought. A missing record (already gone) has nothing to check.
    await assertNoNewOversell(deps, {next: null, previous: stored}, "xx_oversold_delete");
    await showHeldStocks(deps, {next: null, previous: stored});

    await deps.repositories.bookings.delete(input.bookingId);
    deps.records.bookings.remove(input.bookingId);
    deps.runtime.resetTeleport();
    // Removing a booking changes the stock's holdings (mPortfolio).
    deps.runtime.clearStocksPages();
    return {deleted: stored};
}

/**
 * Undoes `removeBookingUsecase`: puts the booking back with its original id.
 *
 * Refused with `xx_undo_conflict` when the data has moved on since the delete:
 * its booking type or stock is gone, or its id is taken. Refused like any
 * save (`xx_oversold_sale`) when, after edits made in the meantime, it would
 * now oversell a stock.
 *
 * The booking goes into the store only when its account is the active one;
 * the store holds no other account's bookings.
 */
export async function restoreBookingUsecase(
    deps: RestoreBookingUsecaseDeps,
    input: { booking: BookingDb }
): Promise<void> {
    const {booking} = input;
    if (await deps.repositories.bookings.findById(booking.cID)) {
        throw undoConflict({entity: "booking", reason: "id taken"});
    }
    const missing = await findMissingReference(deps, booking);
    if (missing) {
        throw undoConflict({entity: "booking", reason: `${missing} gone`});
    }
    await assertNoNewOversell(deps, {next: booking, previous: null}, "xx_oversold_sale");
    await showHeldStocks(deps, {next: booking, previous: null});

    await insertWithOriginalIds(deps, {bookingsDB: [booking]});
    if (booking.cAccountNumberID === deps.settings.activeAccountId) {
        deps.records.bookings.add(booking, true);
    }
    deps.runtime.clearStocksPages();
}

export async function updateBookingUsecase(
    deps: UpdateBookingUsecaseDeps,
    input: { booking: BookingDb }
): Promise<void> {
    // Same guard as the add path. Without it the invariant would hold only for
    // new bookings: an imported undated booking opened in UpdateBooking and
    // saved would keep its blank date, and a dated booking could be edited into
    // an undated one, so blank dates could still enter the store through a form.
    if (!isPlausibleBookingDate(input.booking.cBookDate)) {
        throw appError(
            "xx_blank_book_date",
            ERROR_CATEGORY.VALIDATION,
            true,
            {entity: "booking"}
        );
    }

    await assertReferencesExist(deps, input.booking);
    await assertAmountSide(deps, input.booking);
    const change = {
        next: input.booking,
        previous: await deps.repositories.bookings.findById(input.booking.cID)
    };
    await assertNoNewOversell(deps, change, "xx_oversold_sale");
    await showHeldStocks(deps, change);

    await deps.repositories.bookings.save(input.booking);
    deps.records.bookings.update(input.booking);
    deps.runtime.resetTeleport();
    // A changed amount or count changes the stock's holdings (mPortfolio).
    deps.runtime.clearStocksPages();
}
