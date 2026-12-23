/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {INDEXED_DB} from "@/domain/constants";
import type {QueryOptions, StockDb} from "@/domain/types";
import {validateStock} from "@/domain/validation/validators";

import type {TransactionManagerContract} from "@/adapters/driven/database/transactionManager";

import {createBaseRepository} from "./baseRepository";

/**
 * Creates a stock repository instance.
 */
export function createStockRepository(transactionManager: TransactionManagerContract) {
    // Deliberately does NOT map `cISIN`/`cSymbol`.
    //
    // The `stocks_uk1`/`stocks_uk2` indexes those fields live on are, despite
    // the `uk` prefix, `{unique: false}` and NOT account-scoped (migrator.ts
    // `createStores`; real uniqueness lives on the composite `uk3`/`uk4`,
    // `[cAccountNumberID, cISIN]` / `[cAccountNumberID, cSymbol]`). Mapping
    // them here advertised a `findBy("cISIN", …)` / `deleteBy("cISIN", …)` that
    // would silently match — or delete — stocks belonging to EVERY account.
    //
    // Nothing called either (only findByAccount/deleteByAccount below are used),
    // so this removes a latent cross-account leak rather than changing behavior.
    // `findBy`/`deleteBy` now throw NO_INDEX for these fields, which is the
    // honest answer: there is no account-scoped single-field index to serve them.
    // A composite lookup would need the `uk3`/`uk4` key range, not this map.
    const base = createBaseRepository<StockDb>(
        INDEXED_DB.STORE.STOCKS.NAME,
        transactionManager,
        new Map([
            ["cFadeOut", `${INDEXED_DB.STORE.STOCKS.NAME}_k1`],
            ["cFirstPage", `${INDEXED_DB.STORE.STOCKS.NAME}_k2`],
            ["cAccountNumberID", `${INDEXED_DB.STORE.STOCKS.NAME}_k3`]
        ])
    );


    async function save(data: StockDb | Omit<StockDb, "cID">, options: QueryOptions = {}): Promise<number> {
        // Validate first to apply domain normalizations
        const validated = validateStock(data);
        // Avoid unique index collisions on blank identifiers: IndexedDB indexes
        // empty strings, so with the unique composite indexes (account + ISIN,
        // account + symbol) two stocks with a blank identifier would collide.
        // An omitted field gets no index entry; `StockDb` declares both optional.
        const toPersist: StockDb = {...validated};
        if (toPersist.cISIN?.trim() === "") {
            delete toPersist.cISIN;
        }
        if (toPersist.cSymbol?.trim() === "") {
            delete toPersist.cSymbol;
        }
        return base.save(toPersist, options);
    }

    /**
     * Writes only the fetched date columns of one stock, read-modify-write in
     * a single readwrite transaction. Returns false when the stock no longer
     * exists.
     *
     * Merges into the row as it is when the transaction runs, rather than
     * `save()`-ing a whole in-memory copy: an edit or delete that committed
     * while the quote refresh was running must not be reverted.
     *
     * `isin` is the ISIN the dates were fetched for; a row with that cID but a
     * different ISIN is skipped. An import restores rows with their original
     * cIDs, so a lookup that resolved during an import could otherwise write
     * one company's dates onto another.
     */
    async function updateDates(
        id: number,
        isin: string,
        dates: Pick<StockDb, "cMeetingDay" | "cQuarterDay" | "cAskDates">
    ): Promise<boolean> {
        return transactionManager.execute(
            INDEXED_DB.STORE.STOCKS.NAME,
            "readwrite",
            async (tx) => {
                const stored = await base.findById(id, {tx});
                if (!stored || stored.cISIN !== isin) return false;
                await save({...stored, ...dates}, {tx});
                return true;
            },
            // The dates can be fetched again, so losing them is harmless.
            {durability: "relaxed"}
        );
    }

    /**
     * Finds all stocks for an account
     */
    async function findByAccount(
        accountId: number,
        options: QueryOptions = {}
    ): Promise<StockDb[]> {
        return base.findBy("cAccountNumberID", accountId, options);
    }

    /**
     * Deletes all stocks for an account
     */
    async function deleteByAccount(
        accountId: number,
        options: QueryOptions = {}
    ): Promise<void> {
        return base.deleteBy("cAccountNumberID", accountId, options);
    }

    /**
     * Counts stocks for an account.
     *
     * Counts through the index rather than materializing every row via
     * `findByAccount(...).length` — see `baseRepository.countBy`.
     */
    async function countByAccount(accountId: number): Promise<number> {
        return base.countBy("cAccountNumberID", accountId);
    }

    return {
        ...base,
        save,
        updateDates,
        findByAccount,
        deleteByAccount,
        countByAccount
    };
}