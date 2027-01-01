/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** Settings in a backup, exported and imported through the real file format. */

import {describe, expect, it, vi} from "vitest";

import {exportDatabaseUsecase, importDatabaseUsecase} from "@/app/usecases/backup";
import {INDEXED_DB} from "@/domain/constants";
import type {StorageDataType} from "@/domain/types";
import {createImportExportAdapter} from "@/adapters/driven/importExportAdapter";
import {createRecordsPortMock, makeAccountDb} from "@test/usecases";

const importExportAdapter = createImportExportAdapter();
const CHOSEN = {sSkin: "dark", sService: "none", sSumsPerPage: 5, sIndexes: [], sExchanges: ["EURCHF"]};

async function exportFile(settings: StorageDataType): Promise<string> {
    const writeBufferToFile = vi.fn().mockResolvedValue(true);
    await exportDatabaseUsecase(
        {
            databaseAdapter: {
                getAllRecords: vi.fn().mockResolvedValue({
                    accountsDB: [makeAccountDb({cID: 1})], bookingsDB: [], stocksDB: [], bookingTypesDB: []
                })
            },
            browserAdapter: {manifest: () => ({version: "1"}), writeBufferToFile},
            importExportAdapter,
            runtime: {resetTeleport: vi.fn(), clearStocksPages: vi.fn()}
        },
        {filename: "b.json", settings, confirmLargeFile: vi.fn(), notifyEstimatedSize: vi.fn(), confirmWritten: vi.fn()}
    );
    return writeBufferToFile.mock.calls[0][0] as string;
}

async function importFile(text: string, overrides: {
    atomicImport?: () => Promise<void>;
    applySettings?: () => Promise<void>;
} = {}) {
    const applySettings = vi.fn(overrides.applySettings ?? (async () => undefined));
    const atomicImport = vi.fn(overrides.atomicImport ?? (async () => undefined));
    const input = {
        fileBlob: new Blob([text]),
        initMessages: {title: "T", message: "M"},
        onResetFileInput: vi.fn(),
        onInvalidBackup: vi.fn(),
        onPasswordRejected: vi.fn(),
        onOversoldStocks: vi.fn(),
        confirmUndatedBookings: vi.fn().mockResolvedValue(true),
        confirmProceed: vi.fn().mockResolvedValue(true),
        prepareRollback: vi.fn().mockResolvedValue(true),
        onImported: vi.fn(),
        onError: vi.fn()
    };
    await importDatabaseUsecase({
        importExportAdapter,
        atomicImport,
        applySettings,
        records: createRecordsPortMock(),
        settings: {activeAccountId: -1},
        runtime: {resetTeleport: vi.fn(), clearStocksPages: vi.fn()},
        setStorage: vi.fn().mockResolvedValue(undefined)
    }, input);
    return {applySettings, atomicImport, input};
}

describe("settings in a backup", () => {
    it("are exported and applied again on import, without those of the browser profile", async () => {
        const text = await exportFile({...CHOSEN, sActiveAccountId: 7, sLastExport: 123, sDebugLogs: true});
        expect(JSON.parse(text).settings).toEqual(CHOSEN);

        const {applySettings, atomicImport, input} = await importFile(text);

        expect(applySettings).toHaveBeenCalledExactlyOnceWith(CHOSEN);
        expect(atomicImport.mock.invocationCallOrder[0]).toBeLessThan(applySettings.mock.invocationCallOrder[0]);
        expect(input.onImported).toHaveBeenCalledWith(expect.objectContaining({settings: true}));
    });

    it.each([INDEXED_DB.MIN_SUPPORTED_VERSION, INDEXED_DB.CURRENT_VERSION])(
        "imports an older backup (version %i) without settings and changes none",
        async (cDBVersion) => {
            const {settings: _settings, ...old} = JSON.parse(await exportFile(CHOSEN));
            old.sm.cDBVersion = cDBVersion;

            const {applySettings, atomicImport, input} = await importFile(JSON.stringify(old));

            expect(atomicImport).toHaveBeenCalledTimes(1);
            expect(input.onImported).toHaveBeenCalledWith(expect.objectContaining({accounts: 1, settings: false}));
            expect(applySettings).not.toHaveBeenCalled();
        }
    );

    it("are not applied when writing the data fails", async () => {
        const {applySettings, input} = await importFile(await exportFile(CHOSEN), {
            atomicImport: async () => {
                throw new Error("disk");
            }
        });
        expect(input.onError).toHaveBeenCalledTimes(1);
        expect(applySettings).not.toHaveBeenCalled();
    });

    it("do not undo a finished import when applying them fails", async () => {
        const {input} = await importFile(await exportFile(CHOSEN), {
            applySettings: async () => {
                throw new Error("storage");
            }
        });
        expect(input.onError).not.toHaveBeenCalled();
        expect(input.onImported).toHaveBeenCalledTimes(1);
    });
});
