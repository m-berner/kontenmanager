/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The import dialog with the real backup reader and checks: what a chosen file does to the database. */

import {flushPromises} from "@vue/test-utils";
import {getActivePinia} from "pinia";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {createImportExportAdapter} from "@/adapters/driven/importExportAdapter";
import en from "@/adapters/ui/_locales/en/gui.json";
import ImportDatabase from "@/adapters/ui/components/dialogs/ImportDatabase.vue";
import {attachStoreDeps} from "@/adapters/ui/stores/deps";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {useUndoStore} from "@/adapters/ui/stores/undo";
import {BROWSER_STORAGE, INDEXED_DB} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {createTestAdapters, mountWithApp} from "@test/mount";
import {makeAccountDb, makeBookingDb, makeBookingTypeDb, makeStockDb} from "@test/usecases";

const L = en.components.dialogs.importDatabase;

const atomicImport = vi.fn();
const feedbackConfirm = vi.fn();
const setStorage = vi.fn();
const showSystemNotification = vi.fn();

function makeBackup(overrides: Record<string, unknown> = {}) {
    return {
        sm: {cVersion: "1", cDBVersion: INDEXED_DB.CURRENT_VERSION, cEngine: "test"},
        accounts: [makeAccountDb({cID: 5})],
        bookingTypes: [
            makeBookingTypeDb({cID: 1, cName: "Buy", cRole: "buy", cAccountNumberID: 5}),
            makeBookingTypeDb({cID: 2, cName: "Sell", cRole: "sell", cAccountNumberID: 5})
        ],
        stocks: [makeStockDb({cID: 3, cCompany: "Apple", cAccountNumberID: 5})],
        bookings: [booking({cID: 1, cBookingTypeID: 1, cCount: 10, cDebit: 100})],
        ...overrides
    };
}

const booking = (values: Parameters<typeof makeBookingDb>[0]) =>
    makeBookingDb({cBookDate: "2024-01-02", cStockID: 3, cAccountNumberID: 5, cDebit: 0, cCredit: 0, ...values});

async function setup() {
    const stored = {
        accountsDB: [makeAccountDb({cID: 1})], bookingsDB: [], bookingTypesDB: [], stocksDB: []
    };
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
            isConnected: () => true, atomicImport, getAllRecords: vi.fn().mockResolvedValue(stored)
        },
        fetchAdapter: {clearCache: vi.fn()},
        browserAdapter: {getMessage: (key: string) => key, getUserLocale: () => "en-US", showSystemNotification}
    });
    adapters.alertAdapter.feedbackConfirm = feedbackConfirm;
    const wrapper = await mountWithApp(ImportDatabase, {
        adapters,
        beforeMount: () => {
            attachStoreDeps(getActivePinia()!, {storageAdapter, alertAdapter: adapters.alertAdapter});
            useSettingsStore().activeAccountId = 1;
            useRecordsStore().accounts.add(makeAccountDb({cID: 1}));
            useRuntimeStore().setTeleport({dialogName: "importDatabase", dialogOk: true, dialogVisibility: true});
        }
    });
    const choose = async (content: unknown, name = "backup.json") => {
        const text = typeof content === "string" ? content : JSON.stringify(content);
        wrapper.findComponent({name: "VFileInput"}).vm.$emit("update:modelValue", new File([text], name));
        await flushPromises();
    };
    const ok = async () => {
        await (wrapper.vm as unknown as { onClickOk: () => Promise<void> }).onClickOk();
        await flushPromises();
    };
    return {wrapper, alerts: adapters.alertAdapter, choose, ok};
}

beforeEach(() => {
    vi.resetAllMocks();
    feedbackConfirm.mockResolvedValue(true);
});

afterEach(() => {
    document.body.innerHTML = "";
});

describe("ImportDatabase (mounted with real Vuetify)", () => {
    it("replaces the data with the backup, shows its account and closes", async () => {
        const {wrapper, alerts, choose, ok} = await setup();
        await choose(makeBackup());

        await ok();

        const written = Object.fromEntries(atomicImport.mock.calls[0][0].map(
            (store: { storeName: string; operations: Array<{ type: string; data?: { cID: number } }> }) =>
                [store.storeName, store.operations.map((op) => op.data?.cID ?? op.type)]
        ));
        expect(written).toEqual({
            [INDEXED_DB.STORE.ACCOUNTS.NAME]: ["clear", 5],
            [INDEXED_DB.STORE.BOOKING_TYPES.NAME]: ["clear", 1, 2],
            [INDEXED_DB.STORE.STOCKS.NAME]: ["clear", 3],
            [INDEXED_DB.STORE.BOOKINGS.NAME]: ["clear", 1]
        });
        expect(useSettingsStore().activeAccountId).toBe(5);
        expect(useRecordsStore().accounts.items.map((account) => account.cID)).toEqual([5]);
        expect(useRuntimeStore().dialogVisibility).toBe(false);
        expect(alerts.feedbackError).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("applies and stores the settings of the backup", async () => {
        const {wrapper, choose, ok} = await setup();
        await choose(makeBackup({settings: {[BROWSER_STORAGE.SKIN.key]: "dark"}}));

        await ok();

        expect(useSettingsStore().skin).toBe("dark");
        expect(setStorage).toHaveBeenCalledWith(BROWSER_STORAGE.SKIN.key, "dark");
        wrapper.unmount();
    });

    it("withdraws a pending undo, which would write an old record into the new data", async () => {
        const {wrapper, choose, ok} = await setup();
        const dismiss = vi.spyOn(useUndoStore(), "dismiss");
        await choose(makeBackup());

        await ok();

        expect(dismiss).toHaveBeenCalledTimes(1);
        wrapper.unmount();
    });

    it("asks for a file when none is chosen", async () => {
        const {wrapper, alerts, ok} = await setup();

        await ok();

        expect(alerts.feedbackInfo).toHaveBeenCalledWith(L.title, "xx_db_no_file");
        expect(feedbackConfirm).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("refuses a file that is no .json file, and forgets it", async () => {
        const {wrapper, alerts, choose, ok} = await setup();
        await choose(makeBackup(), "backup.txt");
        expect(showSystemNotification).toHaveBeenCalledWith(L.title, L.messages.invalidSuffix);

        await ok();

        expect(alerts.feedbackInfo).toHaveBeenCalledWith(L.title, "xx_db_no_file");
        expect(atomicImport).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it.each([
        ["is no JSON", "not json", expect.any(String)],
        ["has another structure", {hello: "world"}, "xx_invalid_backup"]
    ])("reports a file that %s, and changes nothing", async (_name, content, message) => {
        const {wrapper, alerts, choose, ok} = await setup();
        await choose(content);

        await ok();

        expect(alerts.feedbackError).toHaveBeenCalledWith(L.title, message, expect.anything());
        expect(feedbackConfirm).not.toHaveBeenCalled();
        expect(atomicImport).not.toHaveBeenCalled();
        expect(useSettingsStore().activeAccountId).toBe(1);
        wrapper.unmount();
    });

    it("refuses a backup that sells more shares than were held, and names the company", async () => {
        const {wrapper, alerts, choose, ok} = await setup();
        await choose(makeBackup({
            bookings: [
                booking({cID: 1, cBookingTypeID: 1, cCount: 10, cDebit: 100}),
                booking({cID: 2, cBookingTypeID: 2, cCount: 11, cCredit: 100, cBookDate: "2024-02-02"})
            ]
        }));

        await ok();

        expect(alerts.feedbackError).toHaveBeenCalledWith(L.title, [L.messages.oversold, "Apple"], {});
        expect(feedbackConfirm).not.toHaveBeenCalled();
        expect(atomicImport).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    describe("with a booking that has no date", () => {
        const undated = () => makeBackup({bookings: [
            booking({cID: 1, cBookingTypeID: 1, cCount: 10, cDebit: 100}),
            booking({cID: 2, cBookingTypeID: 1, cCount: 1, cDebit: 10, cBookDate: ""})
        ]});

        it("asks about it before asking to replace the data", async () => {
            const {wrapper, choose, ok} = await setup();
            await choose(undated());

            await ok();

            expect(feedbackConfirm.mock.calls.map(([title]) => title))
                .toEqual([L.confirmUndatedTitle, L.confirmImportTitle]);
            expect(feedbackConfirm.mock.calls[0][1]).toContain("1 of 2 booking(s)");
            expect(atomicImport).toHaveBeenCalledTimes(1);
            wrapper.unmount();
        });

        it("imports nothing when the user declines", async () => {
            feedbackConfirm.mockResolvedValue(false);
            const {wrapper, choose, ok} = await setup();
            await choose(undated());

            await ok();

            expect(feedbackConfirm).toHaveBeenCalledTimes(1);
            expect(atomicImport).not.toHaveBeenCalled();
            wrapper.unmount();
        });
    });

    it("takes a confirmation that is already open for a no, not for a failed import", async () => {
        feedbackConfirm.mockRejectedValue(
            appError(ERROR_DEFINITIONS.STORES.ALERTS.A.CODE, "store" as never, false)
        );
        const {wrapper, alerts, choose, ok} = await setup();
        await choose(makeBackup());

        await ok();

        expect(atomicImport).not.toHaveBeenCalled();
        expect(alerts.feedbackError).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    // Deriving the key is slow on purpose, more so with coverage on a busy computer.
    describe("with an encrypted backup", {timeout: 30_000}, () => {
        const PASSWORD = "a long password";
        const encrypted = () =>
            createImportExportAdapter().encryptBackup(JSON.stringify(makeBackup()), PASSWORD);

        it("asks for the password only then, and forgets it with the file", async () => {
            const {wrapper, choose} = await setup();
            await choose(makeBackup());
            expect(wrapper.find("input[type=password]").exists()).toBe(false);

            // The start of the file is read first, which flushPromises does not wait for.
            const fieldShown = () =>
                vi.waitFor(() => expect(wrapper.find("input[type=password]").exists()).toBe(true));
            await choose(await encrypted());
            await fieldShown();
            await wrapper.find("input[type=password]").setValue(PASSWORD);
            await choose(await encrypted());
            await fieldShown();
            expect(wrapper.find<HTMLInputElement>("input[type=password]").element.value).toBe("");

            await choose(makeBackup());
            expect(wrapper.find("input[type=password]").exists()).toBe(false);
            wrapper.unmount();
        });

        it("changes nothing without or with a wrong password, and imports with the right one", async () => {
            const {wrapper, alerts, choose, ok} = await setup();
            await choose(await encrypted());

            await ok();
            expect(alerts.feedbackError).toHaveBeenLastCalledWith(L.title, L.messages.passwordMissing, {rateLimitMs: 0});

            await wrapper.find("input[type=password]").setValue("another password");
            await ok();
            expect(alerts.feedbackError).toHaveBeenLastCalledWith(L.title, L.messages.passwordWrong, {rateLimitMs: 0});
            expect(feedbackConfirm).not.toHaveBeenCalled();
            expect(atomicImport).not.toHaveBeenCalled();

            await wrapper.find("input[type=password]").setValue(PASSWORD);
            await ok();
            expect(atomicImport).toHaveBeenCalledTimes(1);
            expect(useRecordsStore().accounts.items.map((account) => account.cID)).toEqual([5]);
            expect(alerts.feedbackError).toHaveBeenCalledTimes(2);
            wrapper.unmount();
        });

        // Reformatted by hand, so the format name is not at the start of the file.
        it("shows the password field after OK if the file was not recognized when chosen", async () => {
            const {wrapper, choose, ok} = await setup();
            const {format, ...rest} = JSON.parse(await encrypted());
            await choose({...rest, format});
            expect(wrapper.find("input[type=password]").exists()).toBe(false);

            await ok();
            await wrapper.find("input[type=password]").setValue(PASSWORD);
            await ok();

            expect(atomicImport).toHaveBeenCalledTimes(1);
            wrapper.unmount();
        });
    });
});
