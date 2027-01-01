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
import type {EncryptedBackup} from "@/domain/types";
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

    // Deriving the key is slow on purpose, more so with coverage on a busy computer.
    describe("with encryption", {timeout: 30_000}, () => {
        const PASSWORD = "a long password";

        async function setupEncrypted(password: string, repeat: string) {
            const mounted = await setup();
            await mounted.wrapper.find("input[type=checkbox]").setValue(true);
            const fields = mounted.wrapper.findAll("input[type=password]");
            await fields[0].setValue(password);
            await fields[1].setValue(repeat);
            return mounted;
        }

        it("offers it, but does not ask for a password unless it is wanted", async () => {
            const {wrapper} = await setup();
            expect(wrapper.findAll("input[type=password]")).toHaveLength(0);

            await wrapper.find("input[type=checkbox]").setValue(true);

            expect(wrapper.findAll("input[type=password]")).toHaveLength(2);
            expect(wrapper.text()).toContain(L.passwordWarning);
            wrapper.unmount();
        });

        it("writes a file that only the password opens", async () => {
            const {wrapper, ok} = await setupEncrypted(PASSWORD, PASSWORD);

            await ok();

            const content = writeBufferToFile.mock.calls[0][0] as string;
            expect(content).not.toContain("accounts");
            expect(content).not.toContain(PASSWORD);
            const {decryptBackup} = createImportExportAdapter();
            const file = JSON.parse(content) as EncryptedBackup;
            expect((await decryptBackup(file, PASSWORD))?.accounts).toHaveLength(1);
            expect(await decryptBackup(file, "another password")).toBeNull();
            wrapper.unmount();
        });

        it.each([
            ["is too short", "elevenchars", "elevenchars", "At least 12 characters"],
            ["is repeated differently", PASSWORD, "a long passwort", en.validators.backupPasswordRules.repeat]
        ])("writes nothing when the password %s", async (_name, password, repeat, message) => {
            const {wrapper, ok} = await setupEncrypted(password, repeat);

            await ok();

            expect(wrapper.text()).toContain(message);
            expect(writeBufferToFile).not.toHaveBeenCalled();
            expect(useRuntimeStore().dialogVisibility).toBe(true);
            wrapper.unmount();
        });

        it("writes a plain file when it is switched off again", async () => {
            const {wrapper, ok} = await setupEncrypted("short", "other");
            await wrapper.find("input[type=checkbox]").setValue(false);

            await ok();

            expect(JSON.parse(writeBufferToFile.mock.calls[0][0]).accounts).toHaveLength(1);
            wrapper.unmount();
        });
    });
});
