/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The export dialog with the real use case and checks: what is written, and when the backup counts as made. */

import {flushPromises} from "@vue/test-utils";
import {getActivePinia} from "pinia";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {createImportExportAdapter} from "@/adapters/driven/importExportAdapter";
import en from "@/adapters/ui/_locales/en/gui.json";
import ExportDatabase from "@/adapters/ui/components/dialogs/ExportDatabase.vue";
import {attachStoreDeps} from "@/adapters/ui/stores/deps";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {BROWSER_STORAGE} from "@/domain/constants";
import {createTestAdapters, mountWithApp} from "@test/mount";
import {makeAccountDb} from "@test/usecases";

const L = en.components.dialogs.exportDatabase;

const writeBufferToFile = vi.fn();
const setStorage = vi.fn();

async function setup(accountsDB = [makeAccountDb({cID: 1})]) {
    const storageAdapter = () => ({
        clearStorage: vi.fn(),
        getStorage: vi.fn().mockResolvedValue({}),
        setStorage,
        addStorageChangedListener: vi.fn(() => vi.fn()),
        installStorageLocal: vi.fn()
    });
    const adapters = createTestAdapters({
        storageAdapter,
        importExportAdapter: createImportExportAdapter(),
        databaseAdapter: {
            isConnected: () => true,
            getAllRecords: vi.fn().mockResolvedValue({accountsDB, bookingsDB: [], bookingTypesDB: [], stocksDB: []})
        },
        browserAdapter: {
            getMessage: (key: string) => key,
            getUserLocale: () => "en-US",
            manifest: () => ({version: "2026.1"}),
            writeBufferToFile
        }
    });
    const wrapper = await mountWithApp(ExportDatabase, {
        adapters,
        beforeMount: () => {
            attachStoreDeps(getActivePinia()!, {storageAdapter, alertAdapter: adapters.alertAdapter});
            useSettingsStore().skin = "dark";
            useRuntimeStore().setTeleport({dialogName: "exportDatabase", dialogOk: true, dialogVisibility: true});
        }
    });
    const ok = async () => {
        await (wrapper.vm as unknown as { onClickOk: () => Promise<void> }).onClickOk();
        await flushPromises();
    };
    return {wrapper, alerts: adapters.alertAdapter, ok};
}

beforeEach(() => {
    vi.resetAllMocks();
    writeBufferToFile.mockResolvedValue(true);
});

afterEach(() => {
    document.body.innerHTML = "";
});

describe("ExportDatabase (mounted with real Vuetify)", () => {
    it("writes the announced file with the data and settings, remembers the time and closes", async () => {
        const {wrapper, ok} = await setup();
        const shown = wrapper.find("textarea").element.value;

        await ok();

        const [content, filename] = writeBufferToFile.mock.calls[0];
        expect(shown).toBe(L.text.replace("{filename}", filename));
        const backup = JSON.parse(content);
        expect(backup.sm.cVersion).toBe("2026.1");
        expect(backup.accounts).toHaveLength(1);
        expect(backup.settings[BROWSER_STORAGE.SKIN.key]).toBe("dark");
        expect(setStorage).toHaveBeenCalledWith(BROWSER_STORAGE.LAST_EXPORT.key, expect.any(Number));
        expect(useRuntimeStore().dialogVisibility).toBe(false);
        wrapper.unmount();
    });

    // Otherwise the backup reminder would stay silent without a backup.
    it("does not count a canceled save as a backup", async () => {
        writeBufferToFile.mockResolvedValue(false);
        const {wrapper, ok} = await setup();

        await ok();

        expect(writeBufferToFile).toHaveBeenCalledTimes(1);
        expect(useSettingsStore().lastExport).toBe(0);
        expect(setStorage).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("reports an empty database, writes nothing and stays open", async () => {
        const {wrapper, alerts, ok} = await setup([]);

        await ok();

        expect(alerts.feedbackError).toHaveBeenCalledTimes(1);
        expect(vi.mocked(alerts.feedbackError).mock.calls[0][0]).toBe(L.title);
        expect(writeBufferToFile).not.toHaveBeenCalled();
        expect(useRuntimeStore().dialogVisibility).toBe(true);
        wrapper.unmount();
    });
});
