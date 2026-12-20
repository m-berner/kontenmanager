/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {ERROR_CATEGORY, INDEXED_DB} from "@/domain/constants";
import type {BatchOperationDescriptor, RecordsDbData} from "@/domain/types";
import {insertWithOriginalIds, undoConflict} from "@/app/usecases/restore";

type Rows = Partial<RecordsDbData>;

function setup(failure?: unknown) {
    const atomicImport = vi.fn<(_d: BatchOperationDescriptor[]) => Promise<void>>();
    if (failure === undefined) atomicImport.mockResolvedValue(undefined);
    else atomicImport.mockRejectedValue(failure);
    return {atomicImport};
}

function written(deps: ReturnType<typeof setup>) {
    return deps.atomicImport.mock.calls[0][0].map((d) => ({
        store: d.storeName,
        ops: d.operations.map((o) => `${o.type}:${(o as { data: { cID: number } }).data.cID}`)
    }));
}

describe("usecases/restore", () => {
    describe("undoConflict", () => {
        it("is a recoverable validation error carrying its context", () => {
            const err = undoConflict({entity: "booking", reason: "stock gone"});
            expect(err).toMatchObject({
                code: "xx_undo_conflict",
                category: ERROR_CATEGORY.VALIDATION,
                recoverable: true,
                context: {entity: "booking", reason: "stock gone"}
            });
        });
    });

    describe("insertWithOriginalIds", () => {
        it("does not write at all when there is nothing to restore", async () => {
            const deps = setup();
            await insertWithOriginalIds(deps, {});
            await insertWithOriginalIds(deps, {accountsDB: [], bookingsDB: [], stocksDB: [], bookingTypesDB: []});
            expect(deps.atomicImport).not.toHaveBeenCalled();
        });

        it("writes only the non-empty stores, parents before children, with add", async () => {
            const deps = setup();
            // Given out of order on purpose: the descriptor order must not depend on key order.
            const data = {
                bookingsDB: [{cID: 7}, {cID: 8}],
                stocksDB: [{cID: 9}],
                bookingTypesDB: [],
                accountsDB: undefined
            } as unknown as Rows;

            await insertWithOriginalIds(deps, data);

            expect(deps.atomicImport).toHaveBeenCalledTimes(1);
            expect(written(deps)).toEqual([
                {store: INDEXED_DB.STORE.STOCKS.NAME, ops: ["add:9"]},
                {store: INDEXED_DB.STORE.BOOKINGS.NAME, ops: ["add:7", "add:8"]}
            ]);
        });

        it("passes the rows through unchanged, ids included", async () => {
            const deps = setup();
            const booking = {cID: 42, cAccountNumberID: 3, cStockID: 9};

            await insertWithOriginalIds(deps, {bookingsDB: [booking]} as unknown as Rows);

            expect(deps.atomicImport.mock.calls[0][0][0].operations[0]).toEqual({type: "add", data: booking});
        });

        it.each([
            ["on the error itself", {name: "ConstraintError"}],
            ["in its context", {name: "AppError", context: {name: "ConstraintError"}}],
            ["in the wrapped original error", {name: "AppError", originalError: {name: "ConstraintError"}}],
            [
                "several levels down",
                {context: {originalError: {context: {originalError: {name: "ConstraintError"}}}}}
            ]
        ])("maps a ConstraintError %s to xx_undo_conflict", async (_where, failure) => {
            const deps = setup(failure);
            await expect(insertWithOriginalIds(deps, {stocksDB: [{cID: 1}]} as unknown as Rows))
                .rejects.toMatchObject({code: "xx_undo_conflict", context: {reason: "constraint"}});
        });

        it("stops looking past five levels and rethrows the original error", async () => {
            const failure = {context: {context: {context: {context: {context: {name: "ConstraintError"}}}}}};
            const deps = setup(failure);
            await expect(insertWithOriginalIds(deps, {stocksDB: [{cID: 1}]} as unknown as Rows)).rejects.toBe(failure);
        });

        it("terminates on a self-referencing error instead of recursing forever", async () => {
            const failure: { name: string; context?: unknown } = {name: "AppError"};
            failure.context = failure;
            const deps = setup(failure);
            await expect(insertWithOriginalIds(deps, {stocksDB: [{cID: 1}]} as unknown as Rows)).rejects.toBe(failure);
        });

        it.each([
            ["an Error", new Error("connection lost")],
            ["a string", "boom"],
            ["null", null]
        ])("rethrows %s that is not a constraint failure unchanged", async (_kind, failure) => {
            const deps = setup(failure);
            await expect(insertWithOriginalIds(deps, {stocksDB: [{cID: 1}]} as unknown as Rows)).rejects.toBe(failure);
        });
    });
});
