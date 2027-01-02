/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import type {PersistDeps, RecordsPort, RepositoriesPort} from "@/app/usecases/ports";

import {BOOKING_TYPE_ROLE, ERROR_CATEGORY, INDEXED_DB} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import type {BookingTypeDb} from "@/domain/types";

export type AddBookingTypeUsecaseDeps = {
    repositories: RepositoriesPort;
    records: RecordsPort;
};

export type DeleteBookingTypeUsecaseDeps = PersistDeps;

export type UpdateBookingTypeUsecaseDeps = PersistDeps;

export async function addBookingTypeUsecase(
    deps: AddBookingTypeUsecaseDeps,
    input: {
        bookingTypeData: Omit<BookingTypeDb, "cID">;
        isDuplicateName: (name: string) => boolean;
    }
): Promise<{ status: "duplicate" } | { status: "roleConflict" } | { status: "added"; id: number }> {
    // Same guard, same reason as addBookingUsecase/addStockUsecase: an orphaned
    // booking type (one whose account doesn't exist) is counted by
    // findExportConsistencyIssues and permanently blocks every database export.
    if (!Number.isInteger(input.bookingTypeData.cAccountNumberID) || input.bookingTypeData.cAccountNumberID <= 0) {
        throw appError(
            "xx_no_active_account",
            ERROR_CATEGORY.VALIDATION,
            true,
            {entity: "bookingType"}
        );
    }

    if (input.isDuplicateName(input.bookingTypeData.cName)) {
        return {status: "duplicate"};
    }

    // Same guard as updateBookingTypeUsecase: an account has at most one type
    // per Buy/Sell/Dividend role, because `resolveTypeIdByRole` takes the first
    // match and bookings under a second one vanish from every portfolio,
    // invest and dividend figure. The add form always seeds role "other", so
    // this is defense in depth, not a path the UI can reach today.
    if (input.bookingTypeData.cRole !== BOOKING_TYPE_ROLE.OTHER) {
        const sameAccountTypes = await deps.repositories.bookingTypes.findByAccount(
            input.bookingTypeData.cAccountNumberID
        );
        if (sameAccountTypes.some((bt) => bt.cRole === input.bookingTypeData.cRole)) {
            return {status: "roleConflict"};
        }
    }

    const id = await deps.repositories.bookingTypes.save(input.bookingTypeData);

    if (id === INDEXED_DB.INVALID_ID) {
        throw appError(
            ERROR_DEFINITIONS.SERVICES.DATABASE.BASE.B.CODE,
            ERROR_CATEGORY.DATABASE,
            true,
            {entity: "bookingType"}
        );
    }

    deps.records.bookingTypes.add({...input.bookingTypeData, cID: id});
    return {status: "added", id};
}

export async function deleteBookingTypeUsecase(
    deps: DeleteBookingTypeUsecaseDeps,
    input: {
        bookingTypeId: number;
        canDelete: (bookingTypeId: number) => boolean;
    }
): Promise<{ status: "not_allowed" } | { status: "roleProtected" } | { status: "deleted" }> {
    if (!input.canDelete(input.bookingTypeId)) {
        return {status: "not_allowed"};
    }

    // A Buy/Sell/Dividend type must stay resolvable for as long as the account is depot-enabled:
    // `resolveTypeIdByRole` (domain/logic.ts) has to find exactly one type per role. The mirror image
    // of updateBookingTypeUsecase's roleConflict guard.
    //
    // Without its Buy type an account cannot record a purchase: BookingForm hides the stock picker and
    // the count field. And the user could not repair it, because the add dialog has no role control
    // and only creates `other` types. With the depot option off, nothing needs the type, and
    // switching it on again creates the missing ones (`createDefaultBookingTypes`). An account that
    // is not found counts as depot-enabled.
    //
    // `canDelete` is checked first: "bookings are assigned" is the more specific answer when both
    // apply.
    const bookingType = await deps.repositories.bookingTypes.findById(input.bookingTypeId);
    if (bookingType && bookingType.cRole !== BOOKING_TYPE_ROLE.OTHER) {
        const account = deps.records.accounts.items.find((a) => a.cID === bookingType.cAccountNumberID);
        if (account?.cWithDepot !== false) return {status: "roleProtected"};
    }

    await deps.repositories.bookingTypes.delete(input.bookingTypeId);
    deps.records.bookingTypes.remove(input.bookingTypeId);
    deps.runtime.resetTeleport();
    return {status: "deleted"};
}

export async function updateBookingTypeUsecase(
    deps: UpdateBookingTypeUsecaseDeps,
    input: {
        bookingType: BookingTypeDb;
        isDuplicateName: (name: string, id: number) => boolean;
    }
): Promise<{ status: "duplicate" } | { status: "roleConflict" } | { status: "roleProtected" } | { status: "updated" }> {
    if (input.isDuplicateName(input.bookingType.cName, input.bookingType.cID)) {
        return {status: "duplicate"};
    }

    // A Buy/Sell/Dividend role must stay unique per account - resolveTypeIdByRole (domain/logic.ts)
    // only ever resolves the first match, so a second same-role type would silently drop bookings
    // recorded under it from portfolio/invest/ dividend totals. "other" is excluded since multiple
    // custom types are fine.
    //
    // Read from the repository rather than `deps.records.bookingTypes.items`: the store holds only the
    // **active** account's booking types.
    const sameAccountTypes = await deps.repositories.bookingTypes.findByAccount(
        input.bookingType.cAccountNumberID
    );
    if (input.bookingType.cRole !== BOOKING_TYPE_ROLE.OTHER) {
        const hasRoleConflict = sameAccountTypes.some(
            (bt) => bt.cID !== input.bookingType.cID && bt.cRole === input.bookingType.cRole
        );
        if (hasRoleConflict) {
            return {status: "roleConflict"};
        }
    }

    // A type's role is fixed once stored, the update counterpart of deleteBookingTypeUsecase's
    // `roleProtected` guard. Re-roling the account's Buy type to "other" would drop every buy from the
    // holdings, so all later sells would read as oversold, and leave the account without a Buy type.
    // The other direction would silently pull that type's bookings into portfolio figures. The dialog
    // has no role control, so the UI never asks for this.
    const stored = sameAccountTypes.find((bt) => bt.cID === input.bookingType.cID);
    if (stored && stored.cRole !== input.bookingType.cRole) {
        return {status: "roleProtected"};
    }

    await deps.repositories.bookingTypes.save(input.bookingType);
    deps.records.bookingTypes.update(input.bookingType);
    deps.runtime.resetTeleport();
    // Holdings depend on booking types (domain/logic.ts resolves Buy/Sell/
    // Dividend by cRole), so a write here can reposition a stock across pages.
    // A stored type's role can no longer change (see roleProtected above), but
    // a record not yet in the repository's view still writes its role, so the
    // cache is still cleared. Only reached on the success path — the
    // duplicate/roleConflict/roleProtected returns write nothing.
    deps.runtime.clearStocksPages();
    return {status: "updated"};
}
