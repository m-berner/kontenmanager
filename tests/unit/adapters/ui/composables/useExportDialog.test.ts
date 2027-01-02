/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {useExportDatabaseDialogController} from "@/adapters/ui/composables/useExportDialog";
import {ERROR_CATEGORY, INDEXED_DB} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {localIsoDate} from "@/domain/utils/utils";
import {makeAccountDb, makeBookingDb, makeBookingTypeDb, makeStockDb} from "@test/usecases";

function makeController(overrides: {
    verify?: { valid: boolean; errors: string[] };
    stringifyResult?: string;
} = {}) {
    const t = (key: string, params?: Record<string, unknown>) =>
        params ? `${key}:${JSON.stringify(params)}` : key;
    const runtime = {resetTeleport: vi.fn(), clearStocksPages: vi.fn()};
    const account = makeAccountDb({cID: 1});

    // One snapshot read in a single transaction, not four per-store `findAll`s
    // — see `DatabaseSnapshotPort` and export.test.ts's own note.
    const databaseAdapter = {
        getAllRecords: vi.fn().mockResolvedValue({
            accountsDB: [account],
            bookingsDB: [makeBookingDb({cAccountNumberID: 1})],
            stocksDB: [makeStockDb({cAccountNumberID: 1})],
            bookingTypesDB: [makeBookingTypeDb({cAccountNumberID: 1})]
        })
    };

    const writeBufferToFile = vi.fn().mockResolvedValue(true);
    const services = {
        browserAdapter: {
            manifest: () => ({version: "1.0.0"}),
            writeBufferToFile
        },
        alertAdapter: {
            feedbackInfo: vi.fn().mockResolvedValue(undefined),
            feedbackConfirm: vi.fn().mockResolvedValue(true)
        },
        importExportAdapter: {
            validateBackup: vi.fn(),
            readJsonFile: vi.fn(),
            stringifyDatabase: vi.fn().mockReturnValue(overrides.stringifyResult ?? "{}"),
            encryptBackup: vi.fn(),
            decryptBackup: vi.fn(),
            verifyExportIntegrity: vi.fn().mockReturnValue(overrides.verify ?? {valid: true, errors: []})
        },
        databaseAdapter
    };

    const recordExport = vi.fn().mockResolvedValue(undefined);
    const controller = useExportDatabaseDialogController({
        t,
        runtime,
        services: services as unknown as Parameters<typeof useExportDatabaseDialogController>[0]["services"],
        getSettings: () => ({}),
        recordExport
    });
    return {controller, services, writeBufferToFile, runtime, recordExport};
}

describe("useExportDatabaseDialogController", () => {
    it("builds a filename with today's date, the current DB version, and the DB name", () => {
        const {controller} = makeController();
        const todayPrefix = localIsoDate();

        expect(controller.filename).toBe(`${todayPrefix}_${INDEXED_DB.CURRENT_VERSION}_${INDEXED_DB.NAME}.json`);
    });

    it("builds dialogText from the translated key with the filename interpolated", () => {
        const {controller} = makeController();
        expect(controller.dialogText.value).toContain(controller.filename);
    });

    it("dialogText stays in sync with the filename run() would actually write, not a snapshot frozen at open time", () => {
        vi.useFakeTimers();
        try {
            const {controller} = makeController();
            const initialFilename = controller.filename;
            expect(controller.dialogText.value).toContain(initialFilename);

            // Cross a day boundary while the dialog stays open.
            vi.setSystemTime(new Date(Date.now() + 24 * 60 * 60 * 1000));
            vi.advanceTimersByTime(60_000);

            expect(controller.dialogText.value).not.toContain(initialFilename);
        } finally {
            vi.useRealTimers();
        }
    });

    it("run() exports, writes the file, and notifies the estimated size for a normal-sized export", async () => {
        const {controller, services, writeBufferToFile} = makeController();

        await controller.run();

        expect(writeBufferToFile).toHaveBeenCalledWith(expect.any(String), controller.filename);
        expect(services.alertAdapter.feedbackInfo).toHaveBeenCalledTimes(1);
        expect(services.alertAdapter.feedbackConfirm).not.toHaveBeenCalled();
    });

    it("run() asks for confirmation instead of notifying when the export is large, and skips the write if declined", async () => {
        const {controller, services, writeBufferToFile} = makeController({
            stringifyResult: "x".repeat(11_000_000)
        });
        (services.alertAdapter.feedbackConfirm as ReturnType<typeof vi.fn>).mockResolvedValue(false);

        await controller.run();

        expect(services.alertAdapter.feedbackConfirm).toHaveBeenCalledTimes(1);
        expect(services.alertAdapter.feedbackInfo).not.toHaveBeenCalled();
        expect(writeBufferToFile).not.toHaveBeenCalled();
    });

    // The backup reminder reads this time; a cancelled export is no backup.
    it("run() takes a confirmation that is already open as a no, and writes nothing", async () => {
        const {controller, services, writeBufferToFile, recordExport} = makeController({
            stringifyResult: "x".repeat(11_000_000)
        });
        services.alertAdapter.feedbackConfirm.mockRejectedValue(
            appError(ERROR_DEFINITIONS.STORES.ALERTS.A.CODE, ERROR_CATEGORY.STORE, true)
        );

        await controller.run();

        expect(writeBufferToFile).not.toHaveBeenCalled();
        expect(recordExport).not.toHaveBeenCalled();
    });

    it("run() fails when the confirmation could not be shown at all", async () => {
        const {controller, services, writeBufferToFile} = makeController({
            stringifyResult: "x".repeat(11_000_000)
        });
        const unavailable = appError(
            ERROR_DEFINITIONS.STORES.ALERTS.SINK_UNAVAILABLE.CODE, ERROR_CATEGORY.STORE, false
        );
        services.alertAdapter.feedbackConfirm.mockRejectedValue(unavailable);

        await expect(controller.run()).rejects.toBe(unavailable);
        expect(writeBufferToFile).not.toHaveBeenCalled();
    });

    it("run() records the export time after a completed export, not after a cancelled one", async () => {
        const done = makeController();
        await done.controller.run();
        expect(done.recordExport).toHaveBeenCalledTimes(1);

        const declined = makeController({stringifyResult: "x".repeat(11_000_000)});
        (declined.services.alertAdapter.feedbackConfirm as ReturnType<typeof vi.fn>).mockResolvedValue(false);
        await declined.controller.run();
        expect(declined.recordExport).not.toHaveBeenCalled();
    });

    // Firefox for Android: only the user knows whether the file was saved.
    it.each([[true, 1], [false, 0]])(
        "run() records an unconfirmed export only if the user says it was saved (%s)",
        async (saved, times) => {
            const {controller, services, writeBufferToFile, recordExport} = makeController();
            writeBufferToFile.mockResolvedValueOnce("unconfirmed");
            services.alertAdapter.feedbackConfirm.mockResolvedValueOnce(saved);

            await controller.run();

            expect(services.alertAdapter.feedbackConfirm).toHaveBeenCalledTimes(1);
            expect(recordExport).toHaveBeenCalledTimes(times);
        }
    );

    it("run() still succeeds when recording the export time fails", async () => {
        const {controller, recordExport, writeBufferToFile} = makeController();
        recordExport.mockRejectedValueOnce(new Error("quota"));

        await expect(controller.run()).resolves.toBeUndefined();
        expect(writeBufferToFile).toHaveBeenCalled();
    });

    it("run() throws when export integrity verification fails, without writing a file", async () => {
        const {controller, writeBufferToFile} = makeController({verify: {valid: false, errors: ["bad"]}});

        await expect(controller.run()).rejects.toThrow();
        expect(writeBufferToFile).not.toHaveBeenCalled();
    });
});