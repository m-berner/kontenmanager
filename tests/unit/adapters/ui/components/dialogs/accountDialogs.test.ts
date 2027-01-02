/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Adding and editing an account, through the real form (I9). Editing must stay
 * possible whatever is stored: once, an account with a blank or invalid IBAN
 * could never be saved again. See AddBooking.test.ts for why this layer is
 * tested at all.
 */

import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {VSelect, VSwitch} from "vuetify/components";

import {BOOKING_TYPE_ROLE} from "@/domain/constants";
import type {AccountDb} from "@/domain/types";
import de from "@/adapters/ui/_locales/de/gui.json";
import en from "@/adapters/ui/_locales/en/gui.json";
import AddAccount from "@/adapters/ui/components/dialogs/AddAccount.vue";
import UpdateAccount from "@/adapters/ui/components/dialogs/UpdateAccount.vue";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {createTestAdapters, fieldByLabel, mountWithApp, pickInSelect, typeInto} from "@test/mount";
import {createRepositoriesPortMock, createTransactionManagerMock, makeAccountDb} from "@test/usecases";

const L = en.components.dialogs.forms.accountForm;
const V = en.validators;
/** Their labels also show the typed value. */
const SWIFT = /^BIC \/ SWIFT/;
const IBAN = /^IBAN/;

const VALID_IBAN = "DE89370400440532013000";
const stored = makeAccountDb({cID: 1, cSwift: "DEUTDEFF", cIban: VALID_IBAN, cLogoUrl: "https://logo.example/x.png"});

async function setup(component: typeof AddAccount | typeof UpdateAccount, accounts: AccountDb[], activeId = 1) {
    const save = vi.fn().mockResolvedValue(7);
    const saveType = vi.fn().mockResolvedValue(20);
    const repositories = createRepositoriesPortMock({accounts: {save}, bookingTypes: {save: saveType}});
    const adapters = createTestAdapters({
        repositories,
        databaseAdapter: {isConnected: () => true, transactionManager: createTransactionManagerMock()},
        faviconAdapter: {MAX_RETRIES: 1, getFaviconUrl: (domain: string) => (domain ? `https://logo.example/${domain}` : "")}
    });
    const wrapper = await mountWithApp(component, {
        adapters,
        beforeMount: () => {
            const settings = useSettingsStore();
            settings.activeAccountId = activeId;
            useRuntimeStore().dialogVisibility = true;
            settings.currency = "USD";
            for (const account of accounts) useRecordsStore().accounts.add(account as typeof stored);
        }
    });
    const ok = () => (wrapper.vm as unknown as { onClickOk: () => Promise<void> }).onClickOk();
    return {wrapper, save, saveType, adapters, ok};
}

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
});

describe("AddAccount (mounted with real Vuetify)", () => {
    const fill = async (wrapper: Awaited<ReturnType<typeof setup>>["wrapper"], swift: string, iban: string) => {
        await typeInto(wrapper, SWIFT, swift);
        await typeInto(wrapper, IBAN, iban);
    };

    it("saves a typed account, without spaces and in capitals, in the default currency", async () => {
        const {wrapper, save, saveType, adapters, ok} = await setup(AddAccount, []);
        await fill(wrapper, "deutdeff", "de89 3704 0044 0532 0130 00");

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toEqual({
            cSwift: "DEUTDEFF", cIban: VALID_IBAN, cLogoUrl: "", cWithDepot: false, cCurrency: "USD"
        });
        expect(saveType).not.toHaveBeenCalled();
        expect(useSettingsStore().activeAccountId).toBe(7);
        expect(adapters.alertAdapter.feedbackSuccess).toHaveBeenCalledTimes(1);
        wrapper.unmount();
    });

    it.each([["en-US", en], ["de-DE", de]])("shows the example entries in the language of the app (%s)", async (locale, texts) => {
        const {wrapper} = await setup(AddAccount, []);
        wrapper.vm.$i18n.locale = locale;
        await wrapper.vm.$nextTick();
        const form = texts.components.dialogs.forms.accountForm;

        expect(fieldByLabel(wrapper, form.searchLabel).attributes("placeholder")).toBe(form.searchPlaceholder);
        expect(fieldByLabel(wrapper, IBAN).attributes("placeholder")).toBe(form.ibanPlaceholder);
        wrapper.unmount();
    });

    it("creates the booking types for buying, selling and dividends with a depot account", async () => {
        const {wrapper, save, saveType, ok} = await setup(AddAccount, []);
        await fill(wrapper, "DEUTDEFF", VALID_IBAN);
        await pickInSelect(wrapper, L.currencyLabel, "EUR");
        await wrapper.findComponent(VSwitch).find("input").setValue(true);

        await ok();

        expect(save.mock.calls[0][0]).toMatchObject({cWithDepot: true, cCurrency: "EUR"});
        expect(saveType.mock.calls.map(([type]) => [type.cRole, type.cAccountNumberID])).toEqual([
            [BOOKING_TYPE_ROLE.BUY, 7], [BOOKING_TYPE_ROLE.SELL, 7], [BOOKING_TYPE_ROLE.DIVIDEND, 7]
        ]);
        wrapper.unmount();
    });

    it.each([
        ["no SWIFT", "", VALID_IBAN, V.swiftRules.required],
        ["a SWIFT of the wrong length", "DEUTDE", VALID_IBAN, V.swiftRules.length],
        ["a malformed SWIFT", "12345678", VALID_IBAN, V.swiftRules.format],
        ["no IBAN", "DEUTDEFF", "", V.ibanRules.required],
        ["a too short IBAN", "DEUTDEFF", "DE8937040044", V.ibanRules.length],
        ["an IBAN with a typing error", "DEUTDEFF", "DE89370400440532013001", V.ibanRules.checksum],
        ["the IBAN of another account", "DEUTDEFF", "de89 3704 0044 0532 0130 00", V.ibanRules.duplicate]
    ])("saves nothing with %s, and says why", async (name, swift, iban, message) => {
        const {wrapper, save, ok} = await setup(AddAccount, name.includes("another account") ? [stored] : []);
        await fill(wrapper, swift, iban);

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(message);
        wrapper.unmount();
    });

    it("clears SWIFT and IBAN, with the value shown in the label, when they are emptied", async () => {
        const {wrapper, save, ok} = await setup(AddAccount, []);
        await fill(wrapper, "deutdeff", VALID_IBAN);
        const labels = () => wrapper.findAll("label").map((label) => label.text()).join("|");
        expect(labels()).toContain("DEUT");
        expect(labels()).toContain("DE89");

        await fill(wrapper, "", "");

        expect(labels()).not.toContain("DEUT");
        expect(labels()).not.toContain("DE89");
        await ok();
        expect(save).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("looks up the bank's logo from the typed address", async () => {
        const {wrapper, save, ok} = await setup(AddAccount, []);
        await fill(wrapper, "DEUTDEFF", VALID_IBAN);
        await typeInto(wrapper, L.searchLabel, "www.deutsche-bank.de");
        await vi.waitFor(async () => {
            const src = wrapper.findComponent({name: "VImg"}).props("src") as string;
            expect(src).toMatch(/^https:\/\/logo\.example\/.*deutsche-bank\.de$/);
        });

        await ok();

        expect(save.mock.calls[0][0].cLogoUrl).toMatch(/deutsche-bank\.de$/);
        wrapper.unmount();
    });
});

describe("UpdateAccount (mounted with real Vuetify)", () => {
    it("shows the stored account, with the IBAN locked, and saves it unchanged", async () => {
        const {wrapper, save, ok} = await setup(UpdateAccount, [stored]);
        expect(fieldByLabel(wrapper, SWIFT).element.value).toBe("DEUTDEFF");
        expect(fieldByLabel(wrapper, IBAN).element.value).toBe(VALID_IBAN);
        expect(fieldByLabel(wrapper, IBAN).element.disabled).toBe(true);

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toEqual(stored);
        wrapper.unmount();
    });

    it.each([
        ["no IBAN", {cIban: ""}],
        ["an invalid IBAN", {cIban: "DE00123"}],
        ["no SWIFT", {cSwift: ""}],
        ["a malformed SWIFT", {cSwift: "ABC"}]
    ])("can still edit an account stored with %s", async (_name, defect) => {
        const {wrapper, save, ok} = await setup(UpdateAccount, [{...stored, ...defect}]);
        expect(wrapper.findAllComponents(VSelect)).toHaveLength(1);
        await pickInSelect(wrapper, L.currencyLabel, "USD");

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toEqual({...stored, ...defect, cCurrency: "USD"});
        wrapper.unmount();
    });

    it("checks a SWIFT that was changed", async () => {
        const {wrapper, save, ok} = await setup(UpdateAccount, [stored]);
        await typeInto(wrapper, SWIFT, "DEUT");

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(V.swiftRules.length);
        wrapper.unmount();
    });

    it("creates the depot's booking types when the depot is switched on", async () => {
        const {wrapper, saveType, ok} = await setup(UpdateAccount, [stored]);
        await wrapper.findComponent(VSwitch).find("input").setValue(true);

        await ok();

        expect(saveType).toHaveBeenCalledTimes(3);
        wrapper.unmount();
    });

    // Otherwise saving the blank form would add a second account.
    it("closes with a message when the account is missing", async () => {
        const {wrapper, adapters, save} = await setup(UpdateAccount, [], 99);

        expect(adapters.alertAdapter.feedbackError).toHaveBeenCalledTimes(1);
        expect(useRuntimeStore().dialogVisibility).toBe(false);
        expect(save).not.toHaveBeenCalled();
        wrapper.unmount();
    });
});
