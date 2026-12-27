/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Adding and editing a company, through the real form (I9): the ISIN lookup,
 * the rules, and that a company stored without ISIN or symbol stays editable.
 * See AddBooking.test.ts for why this layer is tested at all.
 */

import {flushPromises} from "@vue/test-utils";
import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {VCheckbox} from "vuetify/components";

import type {StockRecord} from "@/domain/types";
import en from "@/adapters/ui/_locales/en/gui.json";
import AddStock from "@/adapters/ui/components/dialogs/AddStock.vue";
import UpdateStock from "@/adapters/ui/components/dialogs/UpdateStock.vue";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {createTestAdapters, fieldByLabel, mountWithApp, typeInto} from "@test/mount";
import {createRepositoriesPortMock, makeStockDb} from "@test/usecases";

const L = en.components.dialogs.forms.stockForm;
const V = en.validators;

const APPLE = "US0378331005";
const SAP = "DE0007164600";
const stored = makeStockDb({
    cID: 5, cCompany: "SAP SE", cISIN: SAP, cSymbol: "SAP", cFirstPage: 1, cAccountNumberID: 1,
    cMeetingDay: "2027-05-05", cQuarterDay: "2027-01-28", cURL: "https://www.sap.com", cAskDates: "2026-12-01"
});

async function setup(
    component: typeof AddStock | typeof UpdateStock,
    stocks: StockRecord[],
    {service = "none", activeId = 5}: { service?: string; activeId?: number } = {}
) {
    const save = vi.fn().mockResolvedValue(8);
    const fetchCompanyData = vi.fn();
    const adapters = createTestAdapters({
        repositories: createRepositoriesPortMock({stocks: {save}}),
        fetchAdapter: {fetchCompanyData}
    });
    const wrapper = await mountWithApp(component, {
        adapters,
        beforeMount: () => {
            const settings = useSettingsStore();
            settings.activeAccountId = 1;
            settings.service = service;
            for (const stock of stocks) useRecordsStore().stocks.add(stock);
            useRuntimeStore().activeId = activeId;
            useRuntimeStore().dialogVisibility = true;
        }
    });
    const ok = () => (wrapper.vm as unknown as { onClickOk: () => Promise<void> }).onClickOk();
    const value = (label: string) => fieldByLabel(wrapper, label).element.value;
    return {wrapper, save, fetchCompanyData, adapters, ok, value};
}

afterEach(() => {
    document.body.innerHTML = "";
});

describe("AddStock (mounted with real Vuetify)", () => {
    const fill = async (
        wrapper: Awaited<ReturnType<typeof setup>>["wrapper"],
        {isin = APPLE, company = "Apple Inc.", symbol = "aapl"} = {}
    ) => {
        await typeInto(wrapper, L.isinLabel, isin);
        await typeInto(wrapper, L.companyLabel, company);
        await typeInto(wrapper, L.symbolLabel, symbol);
    };

    it("saves a typed company in the active account, with ISIN and symbol in capitals", async () => {
        const {wrapper, save, adapters, ok} = await setup(AddStock, []);
        await fill(wrapper, {isin: APPLE.toLowerCase()});

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toMatchObject({
            cISIN: APPLE, cCompany: "Apple Inc.", cSymbol: "AAPL", cAccountNumberID: 1
        });
        expect(save.mock.calls[0][0]).not.toHaveProperty("cID");
        expect(adapters.alertAdapter.feedbackSuccess).toHaveBeenCalledTimes(1);
        wrapper.unmount();
    });

    it.each([
        ["no ISIN", {isin: ""}, V.isinRules.required],
        ["a too short ISIN", {isin: "US03783"}, V.isinRules.length],
        ["an ISIN with a typing error", {isin: "US0378331006"}, V.isinRules.luhn],
        ["the ISIN of another company", {isin: SAP}, V.isinRules.duplicate],
        ["no company name", {company: "  "}, V.nameRules.required],
        ["no symbol", {symbol: ""}, V.symbolRules.required],
        ["a too long symbol", {symbol: "A".repeat(33)}, V.symbolRules.length],
        ["a symbol starting with a special character", {symbol: "-SAP"}, V.nameRules.begin],
        ["the symbol of another company", {symbol: "sap"}, V.symbolRules.duplicate]
    ])("saves nothing with %s, and says why", async (_name, input, message) => {
        const {wrapper, save, ok} = await setup(AddStock, [stored]);
        await fill(wrapper, input);

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(message);
        wrapper.unmount();
    });

    describe("looking up the company by ISIN", () => {
        it("fills in name and symbol once the ISIN is complete", async () => {
            const {wrapper, fetchCompanyData, value} = await setup(AddStock, [], {service: "wstreet"});
            fetchCompanyData.mockResolvedValue({company: "Apple Inc.", symbol: "AAPL"});

            await typeInto(wrapper, L.isinLabel, APPLE.slice(0, 11));
            expect(fetchCompanyData).not.toHaveBeenCalled();
            await typeInto(wrapper, L.isinLabel, APPLE.toLowerCase());

            expect(fetchCompanyData).toHaveBeenCalledExactlyOnceWith(APPLE);
            expect([value(L.companyLabel), value(L.symbolLabel)]).toEqual(["Apple Inc.", "AAPL"]);
            wrapper.unmount();
        });

        it("ignores a late answer for an ISIN that has been corrected", async () => {
            const {wrapper, fetchCompanyData, value} = await setup(AddStock, [], {service: "wstreet"});
            let answerLate = (_data: { company: string; symbol: string }): void => undefined;
            fetchCompanyData
                .mockReturnValueOnce(new Promise((resolve) => {
                    answerLate = resolve;
                }))
                .mockResolvedValueOnce({company: "Apple Inc.", symbol: "AAPL"});

            await typeInto(wrapper, L.isinLabel, SAP);
            await typeInto(wrapper, L.isinLabel, APPLE);
            answerLate({company: "SAP SE", symbol: "SAP"});
            await flushPromises();

            expect(value(L.companyLabel)).toBe("Apple Inc.");
            wrapper.unmount();
        });

        /** Starts a lookup that ends only when the test says so. */
        const setupPending = async () => {
            const context = await setup(AddStock, [], {service: "wstreet"});
            const pending = Promise.withResolvers<{ company: string; symbol: string }>();
            context.fetchCompanyData.mockReturnValueOnce(pending.promise);
            await typeInto(context.wrapper, L.isinLabel, APPLE);
            return {...context, pending};
        };

        it.each([
            ["answer", (p: PromiseWithResolvers<{ company: string; symbol: string }>) =>
                p.resolve({company: "Apple Inc.", symbol: "AAPL"})],
            ["failure", (p: PromiseWithResolvers<{ company: string; symbol: string }>) =>
                p.reject(new Error("offline"))]
        ])("keeps what was typed while the lookup ran, on a late %s", async (_name, end) => {
            const {wrapper, pending, value} = await setupPending();
            await typeInto(wrapper, L.companyLabel, "My Apple");
            await typeInto(wrapper, L.symbolLabel, "MYA");

            end(pending);
            await flushPromises();

            expect([value(L.companyLabel), value(L.symbolLabel)]).toEqual(["My Apple", "MYA"]);
            wrapper.unmount();
        });

        it("fills only the field that is still untouched", async () => {
            const {wrapper, pending, value} = await setupPending();
            await typeInto(wrapper, L.companyLabel, "My Apple");

            pending.resolve({company: "Apple Inc.", symbol: "AAPL"});
            await flushPromises();

            expect([value(L.companyLabel), value(L.symbolLabel)]).toEqual(["My Apple", "AAPL"]);
            wrapper.unmount();
        });

        it("does not fill the emptied form after a save", async () => {
            const {wrapper, pending, save, ok, value} = await setupPending();
            await typeInto(wrapper, L.companyLabel, "My Apple");
            await typeInto(wrapper, L.symbolLabel, "MYA");
            await ok();
            expect(save).toHaveBeenCalledTimes(1);

            pending.resolve({company: "Apple Inc.", symbol: "AAPL"});
            await flushPromises();

            expect([value(L.companyLabel), value(L.symbolLabel)]).toEqual(["", ""]);
            wrapper.unmount();
        });

        it("reports nothing once the dialog is closed", async () => {
            const {wrapper, pending, adapters} = await setupPending();
            wrapper.unmount();

            pending.reject(new Error("offline"));
            await flushPromises();

            expect(adapters.alertAdapter.feedbackError).not.toHaveBeenCalled();
        });

        it.each([` ${APPLE} `, "US 037833100 5"])("looks up an ISIN pasted as '%s'", async (pasted) => {
            const {wrapper, fetchCompanyData, value} = await setup(AddStock, [], {service: "wstreet"});
            fetchCompanyData.mockResolvedValue({company: "Apple Inc.", symbol: "AAPL"});

            await typeInto(wrapper, L.isinLabel, pasted);

            expect(fetchCompanyData).toHaveBeenCalledExactlyOnceWith(APPLE);
            expect(value(L.companyLabel)).toBe("Apple Inc.");
            wrapper.unmount();
        });

        it("reports a failed lookup and leaves the fields to be typed", async () => {
            const {wrapper, fetchCompanyData, adapters, value} = await setup(AddStock, [], {service: "wstreet"});
            fetchCompanyData.mockRejectedValue(new Error("offline"));

            await typeInto(wrapper, L.isinLabel, APPLE);

            expect(adapters.alertAdapter.feedbackError).toHaveBeenCalledExactlyOnceWith(
                L.companyDataErrorTitle, expect.anything(), expect.anything()
            );
            expect(value(L.companyLabel)).toBe("");
            wrapper.unmount();
        });

        it("asks no website while the quote service is deactivated", async () => {
            const {wrapper, fetchCompanyData} = await setup(AddStock, []);
            await typeInto(wrapper, L.isinLabel, APPLE);
            expect(fetchCompanyData).not.toHaveBeenCalled();
            wrapper.unmount();
        });
    });
});

describe("UpdateStock (mounted with real Vuetify)", () => {
    it("shows the stored company and saves it unchanged", async () => {
        const {wrapper, save, ok, value} = await setup(UpdateStock, [stored]);
        expect([value(L.isinLabel), value(L.symbolLabel), value(L.meetingDayLabel)]).toEqual([SAP, "SAP", "2027-05-05"]);

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toEqual(stored);
        wrapper.unmount();
    });

    it("saves the check boxes as 1 and 0", async () => {
        const {wrapper, save, ok} = await setup(UpdateStock, [stored]);
        for (const [label, checked] of [[L.fadeOutLabel, true], [L.firstPageLabel, false]] as const) {
            const box = wrapper.findAllComponents(VCheckbox).find((c) => c.props("label") === label);
            await box!.find("input").setValue(checked);
        }

        await ok();

        expect(save.mock.calls[0][0]).toMatchObject({cFadeOut: 1, cFirstPage: 0});
        wrapper.unmount();
    });

    it("can still edit a company stored without ISIN and symbol", async () => {
        const {wrapper, save, ok} = await setup(UpdateStock, [{...stored, cISIN: "", cSymbol: ""}]);
        await typeInto(wrapper, L.companyLabel, "SAP");

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toMatchObject({cID: 5, cCompany: "SAP", cISIN: "", cSymbol: ""});
        wrapper.unmount();
    });

    it.each([
        ["a malformed ISIN", L.isinLabel, "DE000", V.isinRules.length],
        ["the ISIN of another company", L.isinLabel, APPLE, V.isinRules.duplicate],
        ["the symbol of another company", L.symbolLabel, "AAPL", V.symbolRules.duplicate],
        ["an address that is not a web page", L.urlLabel, "javascript:alert(1)", V.urlRules.invalid]
    ])("saves nothing after changing to %s, and says why", async (_name, label, text, message) => {
        const apple = makeStockDb({cID: 6, cCompany: "Apple Inc.", cISIN: APPLE, cSymbol: "AAPL"});
        const {wrapper, save, ok} = await setup(UpdateStock, [stored, apple]);
        await typeInto(wrapper, label, text);

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(message);
        wrapper.unmount();
    });

    // Otherwise saving the blank form would add a second company.
    it("closes with a message when the company is missing", async () => {
        const {wrapper, adapters, save} = await setup(UpdateStock, [stored], {activeId: 99});

        expect(adapters.alertAdapter.feedbackError).toHaveBeenCalledTimes(1);
        expect(useRuntimeStore().dialogVisibility).toBe(false);
        expect(save).not.toHaveBeenCalled();
        wrapper.unmount();
    });
});
