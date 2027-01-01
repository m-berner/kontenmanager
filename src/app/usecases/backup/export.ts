/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import type {
    BrowserPort,
    DatabaseSnapshotPort,
    ImportExportPort,
    RuntimePort
} from "@/app/usecases/ports";

import {ERROR_CATEGORY, INDEXED_DB} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {pickBackupSettings} from "@/domain/importExport/backupSettings";
import {findOversoldStocks} from "@/domain/logic";
import type {StorageDataType} from "@/domain/types";

import {
    createExportMetadata,
    describeExportProblems,
    estimateSizeKb,
    findExportConsistencyIssues,
    hasExportConsistencyIssues,
    listExportConsistencyProblems
} from "./exportHelpers";

/**
 * Size (KB) above which the user is asked to confirm the export.
 *
 * A warning, not a limit — see {@link MAX_EXPORT_SIZE_KB}, which is.
 */
const LARGE_FILE_THRESHOLD_KB = 10000;

/**
 * Hard cap on an export, expressed as the exact size the import path rejects
 * (`INDEXED_DB.MAX_FILE_SIZE`, also checked by `useImportDialog.validateFile`),
 * so the app never writes a backup it would refuse to restore.
 *
 * 64 MB of JSON is hundreds of thousands of bookings, which is why this is a
 * refusal at the boundary rather than a chunking scheme.
 */
const MAX_EXPORT_SIZE_KB = INDEXED_DB.MAX_FILE_SIZE / 1024;

export type ExportDatabaseUsecaseDeps = {
    databaseAdapter: DatabaseSnapshotPort;
    browserAdapter: BrowserPort;
    importExportAdapter: ImportExportPort;
    runtime: RuntimePort;
};

/**
 * The error for an export refused because of the data itself. Its message
 * lists the affected records: without them the user can neither make a backup
 * nor find what to correct.
 */
function refusedExport(
    code: string,
    problems: string[],
    records: Parameters<typeof describeExportProblems>[1]
): Error {
    const error = appError(code, ERROR_CATEGORY.DATABASE, false, {problems});
    error.message = `${error.message}\n${describeExportProblems(problems, records)}`;
    return error;
}

export async function exportDatabaseUsecase(
    deps: ExportDatabaseUsecaseDeps,
    input: {
        filename: string;
        /** The current settings; the ones that belong in a backup are picked here. */
        settings: StorageDataType;
        /**
         * Encrypts the file with this password. `undefined` writes plain JSON; any string,
         * even an empty one, asks for encryption and fails if it is too short.
         */
        password?: string;
        confirmLargeFile: (_estimatedSizeKb: number) => Promise<boolean>;
        notifyEstimatedSize: (_estimatedSizeKb: number) => Promise<void>;
        /** Asks the user whether the file was saved, if the browser cannot tell. */
        confirmWritten: (_filename: string) => Promise<boolean>;
    }
): Promise<{ estimatedSizeKb: number; cancelled: boolean }> {
    // One transaction, via `getAllRecords`, NOT four independent `repository.findAll()` calls: those
    // would read the four stores at four different points in time, and the next step checks the
    // references between them. See `DatabaseSnapshotPort`.
    const {
        accountsDB: accounts,
        bookingsDB: bookings,
        stocksDB: stocks,
        bookingTypesDB: bookingTypes
    } = await deps.databaseAdapter.getAllRecords();

    const issues = findExportConsistencyIssues({accounts, bookings, stocks, bookingTypes});
    // Checked before, and separately from, the referential-integrity issues.
    // Both end in a refusal, but "you have nothing to export yet" is the
    // expected state right after install, while "your database is
    // inconsistent" is a fault, so they get different codes. Category is
    // VALIDATION rather than DATABASE: nothing is wrong with the database.
    if (issues.noAccounts) {
        throw appError(
            ERROR_DEFINITIONS.EXPORT_DATABASE.EMPTY.CODE,
            ERROR_CATEGORY.VALIDATION,
            false
        );
    }

    if (hasExportConsistencyIssues(issues)) {
        throw refusedExport(
            ERROR_DEFINITIONS.EXPORT_DATABASE.A.CODE,
            listExportConsistencyProblems({accounts, bookings, stocks, bookingTypes}),
            {bookings, stocks, bookingTypes}
        );
    }

    // An oversold sale (more shares sold than held at its date) has no cost basis. The booking
    // usecases refuse to create one, so any found here is older than those guards. Refused before
    // anything is written, and the affected companies are appended to the message, because the user
    // has to find and fix those bookings.
    const oversold = findOversoldStocks({bookings, stocks, bookingTypes});
    if (oversold.length > 0) {
        const error = appError(
            "xx_export_oversold",
            ERROR_CATEGORY.VALIDATION,
            false,
            {stockIds: oversold.map((s) => s.cID)}
        );
        error.message = `${error.message}\n${oversold.map((s) => s.cCompany || `#${s.cID}`).join(", ")}`;
        throw error;
    }

    const metaData = createExportMetadata(deps.browserAdapter.manifest().version);
    const dataString = deps.importExportAdapter.stringifyDatabase(
        metaData,
        accounts,
        stocks,
        bookingTypes,
        bookings,
        pickBackupSettings(input.settings)
    );
    const verification = deps.importExportAdapter.verifyExportIntegrity(dataString);
    if (!verification.valid) {
        throw refusedExport(
            ERROR_DEFINITIONS.EXPORT_DATABASE.B.CODE,
            verification.errors,
            {bookings, stocks, bookingTypes}
        );
    }

    // Plain, the bytes written are exactly the bytes verified above. Encrypted, `encryptBackup`
    // has decrypted its result back to them. Either way verifyExportIntegrity attests to the file
    // that is written.
    //
    // Before the size checks: encryption makes the file a third larger, and the import applies its
    // limit to the file.
    const exportData = input.password === undefined
        ? dataString
        : await deps.importExportAdapter.encryptBackup(dataString, input.password);
    const estimatedSize = estimateSizeKb(exportData);

    if (estimatedSize > MAX_EXPORT_SIZE_KB) {
        throw appError(
            ERROR_DEFINITIONS.EXPORT_DATABASE.TOO_LARGE.CODE,
            ERROR_CATEGORY.VALIDATION,
            false,
            {estimatedSizeKb: estimatedSize, maxSizeKb: MAX_EXPORT_SIZE_KB}
        );
    }

    if (estimatedSize > LARGE_FILE_THRESHOLD_KB) {
        const proceed = await input.confirmLargeFile(estimatedSize);
        if (!proceed) return {estimatedSizeKb: estimatedSize, cancelled: true};
    } else {
        await input.notifyEstimatedSize(estimatedSize);
    }

    const result = await deps.browserAdapter.writeBufferToFile(exportData, input.filename);
    const written = result === "unconfirmed" ? await input.confirmWritten(input.filename) : result;
    deps.runtime.resetTeleport();
    // A canceled "Save as" dialog is the same outcome as declining the large-
    // file confirmation above: nothing written, nothing to report.
    return {estimatedSizeKb: estimatedSize, cancelled: !written};
}
