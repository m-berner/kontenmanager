/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {exportDatabaseUsecase} from "@/app/usecases/backup/export";
import {makeAccountDb, makeBookingDb, makeBookingTypeDb, makeStockDb} from "@test/usecases";
import type {ExportDatabaseUsecaseDeps} from "@/app/usecases/backup/export";
import {BOOKING_TYPE_ROLE, ERROR_CATEGORY, INDEXED_DB} from "@/domain/constants";
import {ERROR_DEFINITIONS} from "@/domain/errors";
import type {RecordsDbData} from "@/domain/types";

function makeDeps(overrides: Partial<{
    records: Partial<RecordsDbData>;
    verify: { valid: boolean; errors: string[] };
}> = {}): {
    deps: ExportDatabaseUsecaseDeps;
    writeBufferToFile: ReturnType<typeof vi.fn>;
    getAllRecords: ReturnType<typeof vi.fn>;
} {
    const account = makeAccountDb({cID: 1});
    // One `getAllRecords` stub rather than four per-repository `findAll` stubs:
    // the usecase now takes its snapshot in a single transaction, which is the
    // point of `DatabaseSnapshotPort`. Four independent stubs could not have
    // expressed the difference — that is exactly why the torn read went
    // unnoticed.
    const records: RecordsDbData = {
        accountsDB: [account],
        bookingsDB: [makeBookingDb({cAccountNumberID: 1})],
        stocksDB: [makeStockDb({cAccountNumberID: 1})],
        bookingTypesDB: [makeBookingTypeDb({cAccountNumberID: 1})],
        ...overrides.records
    };
    const getAllRecords = vi.fn().mockResolvedValue(records);

    const writeBufferToFile = vi.fn().mockResolvedValue(true);

    const deps: ExportDatabaseUsecaseDeps = {
        databaseAdapter: {getAllRecords},
        browserAdapter: {
            manifest: () => ({version: "1.2.3"}),
            writeBufferToFile
        },
        importExportAdapter: {
            validateBackup: vi.fn(),
            readJsonFile: vi.fn(),
            stringifyDatabase: vi.fn().mockReturnValue("{}"),
            encryptBackup: vi.fn(),
            decryptBackup: vi.fn(),
            verifyExportIntegrity: vi.fn().mockReturnValue(overrides.verify ?? {valid: true, errors: []})
        },
        runtime: {resetTeleport: vi.fn(), clearStocksPages: vi.fn()}
    };

    return {deps, writeBufferToFile, getAllRecords};
}

describe("usecases/backup/export", () => {
    it("writes the export file and resets teleport for a small, consistent database", async () => {
        const {deps, writeBufferToFile} = makeDeps();
        const notifyEstimatedSize = vi.fn().mockResolvedValue(undefined);
        const confirmLargeFile = vi.fn();

        const res = await exportDatabaseUsecase(deps, {
            filename: "backup.json",
            settings: {},
            confirmLargeFile,
            confirmWritten: vi.fn(),
            notifyEstimatedSize
        });

        expect(writeBufferToFile).toHaveBeenCalledWith(expect.stringContaining("{}"), "backup.json");
        expect(deps.runtime.resetTeleport).toHaveBeenCalledTimes(1);
        expect(notifyEstimatedSize).toHaveBeenCalledTimes(1);
        expect(confirmLargeFile).not.toHaveBeenCalled();
        expect(res.cancelled).toBe(false);
        expect(res.estimatedSizeKb).toBeGreaterThan(0);
    });

    // The export's referential-integrity check is only meaningful over a
    // snapshot the database was actually in. It used to issue four independent
    // `repository.findAll()` calls — none of which pass a `tx`, so each opens
    // its own transaction — and then survey the four results as though they were
    // simultaneous. `getAllRecords` reads all four stores in one readonly
    // transaction for exactly this reason. Asserting the single call is what
    // stops the four-read shape being reintroduced.
    it("reads the whole database in one snapshot call, not per store", async () => {
        const {deps, getAllRecords} = makeDeps();

        await exportDatabaseUsecase(deps, {
            filename: "backup.json",
            settings: {},
            confirmLargeFile: vi.fn(),
            confirmWritten: vi.fn(),
            notifyEstimatedSize: vi.fn().mockResolvedValue(undefined)
        });

        expect(getAllRecords).toHaveBeenCalledTimes(1);
    });

    // The two refusals below must stay DISTINGUISHABLE, which is the whole
    // point: both end in a throw, but "your database is inconsistent" is a
    // fault while "you have nothing to export yet" is the expected state right
    // after install. They used to share EXPORT_DATABASE.A, so a fresh install
    // clicking Export was told its data had failed validation. Asserting the
    // code (not just that it throws) is what keeps them from being merged back.
    it("throws EXPORT_DATABASE.A when a booking references a non-existent account", async () => {
        const {deps} = makeDeps({
            records: {bookingsDB: [makeBookingDb({cAccountNumberID: 999})]}
        });

        await expect(
            exportDatabaseUsecase(deps, {
                filename: "backup.json",
                settings: {},
                confirmLargeFile: vi.fn(),
                confirmWritten: vi.fn(),
                notifyEstimatedSize: vi.fn()
            })
        ).rejects.toMatchObject({code: ERROR_DEFINITIONS.EXPORT_DATABASE.A.CODE});

        expect(deps.browserAdapter.writeBufferToFile).not.toHaveBeenCalled();
    });

    it("throws EXPORT_DATABASE.EMPTY — not the validation-failed error — for an empty database", async () => {
        const {deps} = makeDeps({records: {accountsDB: []}});

        await expect(
            exportDatabaseUsecase(deps, {
                filename: "backup.json",
                settings: {},
                confirmLargeFile: vi.fn(),
                confirmWritten: vi.fn(),
                notifyEstimatedSize: vi.fn()
            })
        ).rejects.toMatchObject({
            code: ERROR_DEFINITIONS.EXPORT_DATABASE.EMPTY.CODE,
            category: ERROR_CATEGORY.VALIDATION
        });

        expect(deps.browserAdapter.writeBufferToFile).not.toHaveBeenCalled();
    });

    it("throws when export integrity verification fails", async () => {
        const {deps} = makeDeps({verify: {valid: false, errors: ["bad JSON"]}});

        await expect(
            exportDatabaseUsecase(deps, {
                filename: "backup.json",
                settings: {},
                confirmLargeFile: vi.fn(),
                confirmWritten: vi.fn(),
                notifyEstimatedSize: vi.fn()
            })
        ).rejects.toThrow();

        expect(deps.browserAdapter.writeBufferToFile).not.toHaveBeenCalled();
    });

    it("names the records behind a dangling reference", async () => {
        const {deps} = makeDeps({
            records: {
                bookingsDB: [makeBookingDb({
                    cID: 17, cAccountNumberID: 1, cStockID: 99, cBookDate: "2024-03-01", cDescription: "Kauf"
                })]
            }
        });

        const err = await exportDatabaseUsecase(deps, {
            filename: "backup.json",
            settings: {},
            confirmLargeFile: vi.fn(),
            confirmWritten: vi.fn(),
            notifyEstimatedSize: vi.fn()
        }).catch((e: unknown) => e);

        expect(err).toMatchObject({code: ERROR_DEFINITIONS.EXPORT_DATABASE.A.CODE});
        expect((err as Error).message)
            .toContain("Booking 17 (2024-03-01, Kauf) references a non-existent stock");
    });

    it("lists what the integrity check found, shortened after ten entries", async () => {
        const errors = Array.from({length: 12}, (_, i) => `Booking ${i + 100} has a negative count`);
        const {deps} = makeDeps({verify: {valid: false, errors}});

        const err = await exportDatabaseUsecase(deps, {
            filename: "backup.json",
            settings: {},
            confirmLargeFile: vi.fn(),
            confirmWritten: vi.fn(),
            notifyEstimatedSize: vi.fn()
        }).catch((e: unknown) => e);

        expect(err).toMatchObject({code: ERROR_DEFINITIONS.EXPORT_DATABASE.B.CODE, context: {problems: errors}});
        const lines = (err as Error).message.split("\n");
        expect(lines).toContain("Booking 109 has a negative count");
        expect(lines).not.toContain("Booking 110 has a negative count");
        expect(lines.at(-1)).toBe("… (+2)");
    });

    it.each([[true, false], [false, true]])(
        "asks the user when the browser cannot confirm the file (saved: %s)",
        async (saved, cancelled) => {
            const {deps, writeBufferToFile} = makeDeps();
            writeBufferToFile.mockResolvedValueOnce("unconfirmed");
            const confirmSaved = vi.fn().mockResolvedValue(saved);

            const res = await exportDatabaseUsecase(deps, {
                filename: "backup.json",
                settings: {},
                confirmLargeFile: vi.fn(),
                notifyEstimatedSize: vi.fn(),
                confirmWritten: confirmSaved
            });

            expect(confirmSaved).toHaveBeenCalledWith("backup.json");
            expect(res.cancelled).toBe(cancelled);
        }
    );

    it("asks for large-file confirmation instead of notifying when over the size threshold, and skips the write if declined", async () => {
        const {deps, writeBufferToFile} = makeDeps();
        // Force a large export by making stringifyDatabase return a big string.
        (deps.importExportAdapter.stringifyDatabase as ReturnType<typeof vi.fn>).mockReturnValue(
            "x".repeat(11_000_000)
        );
        const confirmLargeFile = vi.fn().mockResolvedValue(false);
        const notifyEstimatedSize = vi.fn();

        const res = await exportDatabaseUsecase(deps, {
            filename: "backup.json",
            settings: {},
            confirmLargeFile,
            confirmWritten: vi.fn(),
            notifyEstimatedSize
        });

        expect(confirmLargeFile).toHaveBeenCalledTimes(1);
        expect(notifyEstimatedSize).not.toHaveBeenCalled();
        expect(writeBufferToFile).not.toHaveBeenCalled();
        expect(res.cancelled).toBe(true);
    });

    // A canceled "Save as" dialog is the user's decision, like declining the
    // large-file confirmation — not an export failure.
    it("reports a canceled save dialog as cancelled, not as an error", async () => {
        const {deps, writeBufferToFile} = makeDeps();
        writeBufferToFile.mockResolvedValueOnce(false);

        const res = await exportDatabaseUsecase(deps, {
            filename: "backup.json",
            settings: {},
            confirmLargeFile: vi.fn(),
            confirmWritten: vi.fn(),
            notifyEstimatedSize: vi.fn()
        });

        expect(res.cancelled).toBe(true);
    });

    it("writes the file when the user confirms a large export", async () => {
        const {deps, writeBufferToFile} = makeDeps();
        (deps.importExportAdapter.stringifyDatabase as ReturnType<typeof vi.fn>).mockReturnValue(
            "x".repeat(11_000_000)
        );
        const confirmLargeFile = vi.fn().mockResolvedValue(true);

        const res = await exportDatabaseUsecase(deps, {
            filename: "backup.json",
            settings: {},
            confirmLargeFile,
            confirmWritten: vi.fn(),
            notifyEstimatedSize: vi.fn()
        });

        expect(writeBufferToFile).toHaveBeenCalledTimes(1);
        expect(res.cancelled).toBe(false);
    });

    it("cancels the export, writing nothing, when a stock is oversold, and names the stock", async () => {
        const {deps, writeBufferToFile} = makeDeps({
            records: {
                stocksDB: [makeStockDb({cID: 5, cCompany: "Oversold AG", cAccountNumberID: 1})],
                bookingTypesDB: [
                    makeBookingTypeDb({cID: 1, cAccountNumberID: 1, cRole: BOOKING_TYPE_ROLE.BUY}),
                    makeBookingTypeDb({cID: 2, cAccountNumberID: 1, cRole: BOOKING_TYPE_ROLE.SELL})
                ],
                bookingsDB: [
                    makeBookingDb({cID: 1, cStockID: 5, cBookingTypeID: 1, cCount: 10, cBookDate: "2024-01-01"}),
                    makeBookingDb({cID: 2, cStockID: 5, cBookingTypeID: 2, cCount: 15, cBookDate: "2024-01-02"})
                ]
            }
        });

        const err = await exportDatabaseUsecase(deps, {
            filename: "backup.json",
            settings: {},
            confirmLargeFile: vi.fn(),
            confirmWritten: vi.fn(),
            notifyEstimatedSize: vi.fn()
        }).catch((e: unknown) => e);

        expect(err).toMatchObject({code: "xx_export_oversold", category: ERROR_CATEGORY.VALIDATION});
        expect((err as Error).message).toContain("Oversold AG");
        expect(deps.importExportAdapter.stringifyDatabase).not.toHaveBeenCalled();
        expect(writeBufferToFile).not.toHaveBeenCalled();
    });

    describe("with a password", () => {
        const input = (password?: string) => ({
            filename: "backup.json", settings: {}, password, confirmLargeFile: vi.fn(),
            confirmWritten: vi.fn(), notifyEstimatedSize: vi.fn().mockResolvedValue(undefined)
        });

        it("writes the encrypted text instead of the JSON", async () => {
            const {deps, writeBufferToFile} = makeDeps();
            vi.mocked(deps.importExportAdapter.encryptBackup).mockResolvedValue("ENCRYPTED");

            await exportDatabaseUsecase(deps, input("long enough password"));

            expect(deps.importExportAdapter.encryptBackup).toHaveBeenCalledWith("{}", "long enough password");
            expect(writeBufferToFile).toHaveBeenCalledWith("ENCRYPTED", "backup.json");
        });

        it("does not encrypt without one", async () => {
            const {deps, writeBufferToFile} = makeDeps();

            await exportDatabaseUsecase(deps, input());

            expect(deps.importExportAdapter.encryptBackup).not.toHaveBeenCalled();
            expect(writeBufferToFile).toHaveBeenCalledWith("{}", "backup.json");
        });

        it("writes nothing when the encryption fails, also for an empty password", async () => {
            const {deps, writeBufferToFile} = makeDeps();
            vi.mocked(deps.importExportAdapter.encryptBackup).mockRejectedValue(new Error("no"));

            await expect(exportDatabaseUsecase(deps, input(""))).rejects.toThrow("no");

            expect(writeBufferToFile).not.toHaveBeenCalled();
        });

        // The import limits the file, and the encrypted one is larger.
        it("applies the size limit to the encrypted text", {timeout: 30_000}, async () => {
            const {deps, writeBufferToFile} = makeDeps();
            vi.mocked(deps.importExportAdapter.encryptBackup)
                // 4 bytes each: the size is counted character by character, which is slow with coverage.
                .mockResolvedValue("😀".repeat(INDEXED_DB.MAX_FILE_SIZE / 4 + 1));

            await expect(exportDatabaseUsecase(deps, input("long enough password")))
                .rejects.toMatchObject({code: ERROR_DEFINITIONS.EXPORT_DATABASE.TOO_LARGE.CODE});

            expect(writeBufferToFile).not.toHaveBeenCalled();
        });
    });
});
