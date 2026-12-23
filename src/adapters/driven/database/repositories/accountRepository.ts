/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {INDEXED_DB} from "@/domain/constants";
import type {AccountDb} from "@/domain/types";
import {validateAccount} from "@/domain/validation/validators";

import type {TransactionManagerContract} from "@/adapters/driven/database/transactionManager";

import {createBaseRepository} from "./baseRepository";

/**
 * Creates an account repository instance.
 */
export function createAccountRepository(transactionManager: TransactionManagerContract) {
    const base = createBaseRepository<AccountDb>(
        INDEXED_DB.STORE.ACCOUNTS.NAME,
        transactionManager,
        new Map([["cIban", `${INDEXED_DB.STORE.ACCOUNTS.NAME}_uk1`]])
    );

    async function save(data: AccountDb | Omit<AccountDb, "cID">, options = {}): Promise<number> {
        const validated = validateAccount(data);

        // Omit a blank IBAN rather than persisting `""`, like `stockRepository.save()` does for a
        // blank `cISIN`/`cSymbol`. IndexedDB indexes an empty string as a real value but leaves an
        // absent key out, and `accounts_uk1` is `unique: true` on `cIban` across the **whole**
        // database, so a second account with a stored `""` would fail with a raw ConstraintError.
        //
        // The form requires a valid IBAN, but `validateAccount` only *logs a warning* for an invalid
        // one, so a non-form caller can get here with `""`.
        const toPersist: AccountDb = {...validated};
        if (toPersist.cIban?.trim() === "") {
            delete toPersist.cIban;
        }

        return base.save(toPersist, options);
    }

    /**
     * Finds an account by IBAN
     */
    async function findByIBAN(iban: string): Promise<AccountDb | null> {
        const accounts = await base.findBy("cIban", iban);
        return accounts[0] || null;
    }

    /**
     * Checks if an IBAN exists
     */
    async function ibanExists(iban: string): Promise<boolean> {
        const account = await findByIBAN(iban);
        return !!account;
    }

    return {
        ...base,
        save,
        findByIBAN,
        ibanExists
    };
}