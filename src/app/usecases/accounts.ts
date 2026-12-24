/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {setActiveAccountIdPersisted} from "@/app/usecases/portAdapters";
import type {
    DatabaseAccountsPort,
    PersistDeps,
    RecordsPort,
    RepositoriesPort,
    RuntimePort,
    SettingsPort,
    TxOptions
} from "@/app/usecases/ports";
import {type AtomicWritePort, insertWithOriginalIds, undoConflict} from "@/app/usecases/restore";

import type {BookingTypeRoleType} from "@/domain/constants";
import {BOOKING_TYPE_ROLE, ERROR_CATEGORY, INDEXED_DB} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {createPlaceholderStock} from "@/domain/logic";
import type {AccountDb, BookingTypeDb, RecordsDbData, StorageValueType} from "@/domain/types";
import {log} from "@/domain/utils/utils";
import {isDuplicateBookingTypeName} from "@/domain/validation/duplicates";
import {normalizeBookingTypeName} from "@/domain/validation/validators";

export type AddAccountUsecaseDeps = {
    databaseAdapter: DatabaseAccountsPort;
    repositories: RepositoriesPort;
    records: RecordsPort;
    settings: SettingsPort;
    runtime: RuntimePort;
    setStorage: (key: string, value: StorageValueType) => Promise<void>;
};

export type DeleteAccountUsecaseDeps = {
    databaseAdapter: DatabaseAccountsPort;
    records: RecordsPort;
    settings: SettingsPort;
    runtime: RuntimePort;
    setStorage: (key: string, value: StorageValueType) => Promise<void>;
};

export type RestoreAccountUsecaseDeps = DeleteAccountUsecaseDeps & AtomicWritePort;

export type UpdateAccountUsecaseDeps = PersistDeps & {
    databaseAdapter: DatabaseAccountsPort;
    /** Read to decide whether the edited account's new types belong in the store. */
    settings: SettingsPort;
};

type DefaultBookingType = {
    cID: number;
    cName: string;
    cAccountNumberID: number;
    cRole: BookingTypeRoleType;
};

/**
 * Creates whichever of an account's default Buy/Sell/Dividend-role booking types don't already exist.
 * Shared by addAccountUsecase (new depot account, existingRoles is always empty) and
 * updateAccountUsecase (an existing account whose withDepot flips from false to true), so both stamp
 * the same explicit cRole.
 *
 * Skipping already-present roles makes this idempotent: toggling withDepot off deletes nothing, so
 * toggling it back on must not create duplicate same-role types, since resolveTypeIdByRole
 * (domain/logic.ts) only ever resolves the first match and would silently drop bookings recorded under
 * any later duplicate.
 */
async function createDefaultBookingTypes(
    repositories: RepositoriesPort,
    accountId: number,
    labels: { buy: string; sell: string; dividend: string },
    existing: BookingTypeDb[],
    options?: TxOptions
): Promise<DefaultBookingType[]> {
    const existingRoles = new Set<BookingTypeRoleType>(existing.map((bt) => bt.cRole));
    const defaults = [
        {
            cName: normalizeBookingTypeName(labels.buy),
            cAccountNumberID: accountId,
            cRole: BOOKING_TYPE_ROLE.BUY
        },
        {
            cName: normalizeBookingTypeName(labels.sell),
            cAccountNumberID: accountId,
            cRole: BOOKING_TYPE_ROLE.SELL
        },
        {
            cName: normalizeBookingTypeName(labels.dividend),
            cAccountNumberID: accountId,
            cRole: BOOKING_TYPE_ROLE.DIVIDEND
        }
    ].filter((bt) => !existingRoles.has(bt.cRole));

    const createdTypes: DefaultBookingType[] = [];
    // Every create/rename path refuses a case-insensitive duplicate name. Skipping by role alone would
    // let an `other`-role type the user named "Dividende" get a second, role-dividend "Dividende" when
    // the depot is switched on: two indistinguishable ShowAccounting rows, and neither type could be
    // saved unchanged. The user's type is NOT re-roled instead: its bookings would become
    // dividend/buy/sell bookings and could break that role's invariants.
    const taken: BookingTypeDb[] = [...existing];
    for (const def of defaults) {
        let cName = def.cName;
        for (let n = 2; isDuplicateBookingTypeName(taken, cName); n++) {
            cName = `${def.cName} (${n})`;
        }
        const bt = {...def, cName};
        const id = await repositories.bookingTypes.save(bt, options);
        if (id === INDEXED_DB.INVALID_ID) {
            throw appError(
                ERROR_DEFINITIONS.SERVICES.DATABASE.BASE.B.CODE,
                ERROR_CATEGORY.DATABASE,
                true,
                {entity: "bookingType"}
            );
        }
        createdTypes.push({cID: id, ...bt});
        taken.push({cID: id, ...bt});
    }
    return createdTypes;
}

export async function addAccountUsecase(
    deps: AddAccountUsecaseDeps,
    input: {
        accountData: Omit<AccountDb, "cID">;
        withDepot: boolean;
        bookingTypeLabels: { buy: string; sell: string; dividend: string };
        initMessages: { title: string; message: string };
    }
): Promise<{ accountId: number; createdBookingTypes: number }> {
    const result = await deps.databaseAdapter.transactionManager.execute(
        [INDEXED_DB.STORE.ACCOUNTS.NAME, INDEXED_DB.STORE.BOOKING_TYPES.NAME],
        "readwrite",
        async (tx: IDBTransaction) => {
            const accountId = await deps.repositories.accounts.save(input.accountData, {tx});
            if (accountId === INDEXED_DB.INVALID_ID) {
                throw appError(
                    ERROR_DEFINITIONS.SERVICES.DATABASE.BASE.B.CODE,
                    ERROR_CATEGORY.DATABASE,
                    true,
                    {entity: "account"}
                );
            }

            const createdTypes: DefaultBookingType[] = input.withDepot
                ? await createDefaultBookingTypes(
                    deps.repositories,
                    accountId,
                    input.bookingTypeLabels,
                    [],
                    {tx}
                )
                : [];

            return {accountId, createdTypes};
        }
    );

    deps.records.accounts.add({...input.accountData, cID: result.accountId});

    // Clear stale bookings/bookingTypes/stocks left over from the previously
    // active account before populating the new account's own booking types.
    deps.records.clean(false);
    for (const bt of result.createdTypes) deps.records.bookingTypes.add(bt);
    // Every path that populates the stocks store (see initializeRecords) also seeds this sentinel "no
    // stock" row that BookingForm.vue's stock picker relies on for a blank option. `prepend: true`
    // matches initializeRecords, so the sentinel has the same position on both paths.
    deps.records.stocks.add(createPlaceholderStock(result.accountId), true);

    try {
        await setActiveAccountIdPersisted(deps, result.accountId);
    } catch (err) {
        // The account and its default booking types are already committed
        // to IndexedDB and the in-memory store at this point; undo both so
        // a retry after this failure can't create a duplicate account.
        deps.records.accounts.remove(result.accountId);
        deps.records.clean(false);
        try {
            await deps.databaseAdapter.deleteAccountRecords(result.accountId);
        } catch (cleanupErr) {
            // Preserve the original persistence failure as the thrown error;
            // a failure here only means a retry may see a stale DB record.
            log("USECASES accounts: rollback cleanup failed after setActiveAccountIdPersisted failure", cleanupErr);
        }
        // setActiveAccountIdPersisted already reverted settings.activeAccountId
        // to the previously active account, but that account's bookings/
        // bookingTypes/stocks were already wiped by records.clean(false) above
        // (in anticipation of the switch succeeding) and never repopulated;
        // restore them from IndexedDB, which was never touched for that account.
        const previousAccountId = deps.settings.activeAccountId;
        if (previousAccountId !== INDEXED_DB.INVALID_ID) {
            const storesDB = await deps.databaseAdapter.getAccountRecords(previousAccountId);
            await deps.records.init(storesDB, input.initMessages);
        }
        throw err;
    }

    deps.runtime.resetTeleport();
    return {
        accountId: result.accountId,
        createdBookingTypes: result.createdTypes.length
    };
}

export async function deleteActiveAccountUsecase(
    deps: DeleteAccountUsecaseDeps,
    input: {
        initMessages: { title: string; message: string };
    }
): Promise<{ newActiveAccountId: number; deleted: RecordsDbData }> {
    const accountToDelete = deps.settings.activeAccountId;
    // Everything the cascade below removes, for an undo (`restoreAccountUsecase`).
    // `getAccountRecords` returns every account, so keep only the deleted one.
    const snapshot = await deps.databaseAdapter.getAccountRecords(accountToDelete);
    const deleted: RecordsDbData = {
        ...snapshot,
        accountsDB: snapshot.accountsDB.filter((account) => account.cID === accountToDelete)
    };
    await deps.databaseAdapter.deleteAccountRecords(accountToDelete);
    deps.records.accounts.remove(accountToDelete);

    // INDEXED_DB.INVALID_ID, not a bare -1: it is the named "no active account"
    // sentinel and is what every other call site in this layer compares against
    // (import.ts's activeId fallback, addAccountUsecases rollback below).
    const newActiveAccountId = deps.records.accounts.items.length === 0
        ? INDEXED_DB.INVALID_ID
        : deps.records.accounts.items[0].cID;

    // accountToDelete is already gone from IndexedDB, so if persisting the new
    // id fails, setActiveAccountIdPersisted would revert settings.activeAccountId
    // back to a now-nonexistent account. Force it forward regardless, run the
    // same in-memory cleanup either way, then surface the persistence failure.
    let persistError: unknown;
    try {
        await setActiveAccountIdPersisted(deps, newActiveAccountId);
    } catch (err) {
        deps.settings.activeAccountId = newActiveAccountId;
        persistError = err;
    }

    if (newActiveAccountId === INDEXED_DB.INVALID_ID) {
        deps.records.clean(false);
    } else {
        const storesDB = await deps.databaseAdapter.getAccountRecords(newActiveAccountId);
        await deps.records.init(storesDB, input.initMessages);
    }

    deps.runtime.resetTeleport();
    if (persistError !== undefined) throw persistError;
    return {newActiveAccountId, deleted};
}

/**
 * Undoes `deleteActiveAccountUsecase`: puts the account and everything the
 * delete cascaded to (bookings, booking types, stocks) back with their
 * original ids in one transaction, and makes it the active account again.
 *
 * Refused with `xx_undo_conflict` when its id or its IBAN has been taken
 * since the delete; nothing is written then.
 *
 * If only switching to it fails, the account is restored and listed but the
 * previously active account stays active; the error is rethrown.
 */
export async function restoreAccountUsecase(
    deps: RestoreAccountUsecaseDeps,
    input: {
        deleted: RecordsDbData;
        initMessages: { title: string; message: string };
    }
): Promise<{ accountId: number }> {
    const account = input.deleted.accountsDB[0];
    if (account === undefined) {
        throw undoConflict({entity: "account", reason: "nothing to restore"});
    }
    if (deps.records.accounts.items.some((entry) => entry.cID === account.cID)) {
        throw undoConflict({entity: "account", reason: "id taken"});
    }

    await insertWithOriginalIds(deps, input.deleted);
    deps.records.accounts.add(account);

    await setActiveAccountIdPersisted(deps, account.cID);
    const storesDB = await deps.databaseAdapter.getAccountRecords(account.cID);
    await deps.records.init(storesDB, input.initMessages);
    deps.runtime.resetTeleport();
    return {accountId: account.cID};
}

export async function updateAccountUsecase(
    deps: UpdateAccountUsecaseDeps,
    input: {
        account: AccountDb;
        previousWithDepot: boolean;
        bookingTypeLabels: { buy: string; sell: string; dividend: string };
    }
): Promise<void> {
    // withDepot flipping false -> true needs the same default Buy/Sell/Dividend
    // types addAccountUsecase creates for a brand-new depot account. Otherwise,
    // the account claims to be depot-enabled (Company nav appears) but has no
    // role-classified booking type a stock-related booking could ever resolve to.
    // existingRoles makes this idempotent: toggling withDepot off and back on
    // repeatedly must fill in only whatever roles are actually missing, not
    // create duplicates of roles the account already has.
    // Both writes share one transaction (matching addAccountUsecase) so a
    // mid-loop booking-type save failure can't leave the account persisted as
    // depot-enabled with a partial, permanently-stuck-or-duplicable role set.
    const createdTypes = await deps.databaseAdapter.transactionManager.execute(
        [INDEXED_DB.STORE.ACCOUNTS.NAME, INDEXED_DB.STORE.BOOKING_TYPES.NAME],
        "readwrite",
        async (tx: IDBTransaction) => {
            await deps.repositories.accounts.save(input.account, {tx});

            if (!input.account.cWithDepot || input.previousWithDepot) {
                return [];
            }

            // Read from the repository, not from `deps.records.bookingTypes`: the store holds only the
            // **active** account's booking types, so for any other account the set would be empty and
            // `createDefaultBookingTypes` would create a *second* Buy/Sell/Dividend set.
            // `resolveTypeIdByRole` resolves only the first match per role, so bookings under a
            // duplicate would silently disappear from the portfolio, invest and dividend figures.
            //
            // Runs on the same `tx`, so it sees a consistent view.
            const existing = await deps.repositories.bookingTypes.findByAccount(input.account.cID, {tx});
            return createDefaultBookingTypes(
                deps.repositories,
                input.account.cID,
                input.bookingTypeLabels,
                existing,
                {tx}
            );
        }
    );

    const previousCurrency = deps.records.accounts.items
        .find((account) => account.cID === input.account.cID)?.cCurrency;
    deps.records.accounts.update(input.account);
    // `records.bookingTypes` holds only the ACTIVE account's types — the same
    // contract the repository read above respects. Pushing another account's
    // new Buy/Sell/Dividend types into it would offer them in the booking form,
    // and `resolveTypeIdByRole` (first match wins) could pick the other
    // account's Buy id. They are in the DB and load on the next account switch.
    if (input.account.cID === deps.settings.activeAccountId) {
        for (const bt of createdTypes) deps.records.bookingTypes.add(bt);
        // The loaded prices are in the previous currency. A stock without an exchange rate keeps its
        // price, so 140 EUR would stay on screen as 140 USD.
        if (previousCurrency !== input.account.cCurrency) deps.records.stocks.clearQuotes();
    }

    deps.runtime.resetTeleport();
    // Editing an account can change `cCurrency`, the currency quotes are
    // converted INTO. Invalidate the freshness markers so the next render
    // re-fetches. The new divisors come from `AppIndex`'s `displayCurrency`
    // watcher, which re-fetches the FX pairs and clears the pages again; this
    // call stays so this usecase does not depend on a UI watcher for its own
    // concern.
    //
    // Unconditional rather than gated on the currency actually having changed:
    // the flag is a cheap in-memory marker, and the other write usecases
    // invalidate on every write for the same reason.
    deps.runtime.clearStocksPages();
}
