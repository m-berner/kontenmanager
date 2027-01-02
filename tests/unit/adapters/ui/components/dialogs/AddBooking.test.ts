/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * AddBooking mounted with real Vuetify (W14): input goes in as the strings a
 * user types, and the assertions are on what reaches the repository. This is
 * the layer where the 2026 form bugs lived. Vuetify passes a number field's
 * value to its rules as a string, so a `typeof v === "number"` rule once
 * refused every typed share count and no stock booking could be saved, and
 * the same string reached the store and turned the holdings sum into string
 * concatenation. Neither showed up in a plain-TS test.
 */

import {flushPromises} from "@vue/test-utils";
import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {BOOKING_TYPE_ROLE} from "@/domain/constants";
import {type BookingFieldSet, bookingFieldsForRole} from "@/domain/mapping/bookingFields";
import en from "@/adapters/ui/_locales/en/gui.json";
import AddBooking from "@/adapters/ui/components/dialogs/AddBooking.vue";
import {useAlertsStore} from "@/adapters/ui/stores/alerts";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {createTestAdapters, fieldByLabel, mountWithApp, pickInSelect, typeAmount, typeInto} from "@test/mount";
import {createRepositoriesPortMock, makeBookingTypeDb, makeStockDb} from "@test/usecases";

const L = en.components.dialogs.forms.bookingForm;
const BUY = 1;
const SELL = 2;
const DEPOSIT = 3;
const DIVIDEND = 4;
const STOCK = 5;

async function setup() {
    const save = vi.fn().mockResolvedValue(9);
    const bookingTypes = [
        makeBookingTypeDb({cID: BUY, cName: "Buy", cRole: BOOKING_TYPE_ROLE.BUY}),
        makeBookingTypeDb({cID: SELL, cName: "Sell", cRole: BOOKING_TYPE_ROLE.SELL}),
        makeBookingTypeDb({cID: DEPOSIT, cName: "Deposit", cRole: BOOKING_TYPE_ROLE.OTHER}),
        makeBookingTypeDb({cID: DIVIDEND, cName: "Dividend", cRole: BOOKING_TYPE_ROLE.DIVIDEND})
    ];
    const repositories = createRepositoriesPortMock({
        bookings: {save},
        bookingTypes: {
            findByAccount: vi.fn().mockResolvedValue(bookingTypes),
            findById: vi.fn(async (id: number) => bookingTypes.find((bt) => bt.cID === id) ?? null)
        },
        stocks: {findById: vi.fn(async (id: number) => (id === STOCK ? makeStockDb({cID: STOCK}) : null))}
    });
    const adapters = createTestAdapters({repositories});
    const wrapper = await mountWithApp(AddBooking, {
        adapters,
        beforeMount: () => {
            useSettingsStore().activeAccountId = 1;
            const records = useRecordsStore();
            for (const bt of bookingTypes) records.bookingTypes.add(bt);
            records.stocks.add(makeStockDb({cID: STOCK, cCompany: "SAP SE", cAccountNumberID: 1}));
        }
    });
    const ok = () => (wrapper.vm as unknown as { onClickOk: () => Promise<void> }).onClickOk();
    return {wrapper, save, adapters, ok};
}

/** A complete, valid buy, typed field by field. */
async function fillBuy(wrapper: Awaited<ReturnType<typeof setup>>["wrapper"], count = "10") {
    await typeInto(wrapper, L.dateLabel, "2024-03-01");
    await pickInSelect(wrapper, L.bookingTypeLabel, BUY);
    await pickInSelect(wrapper, L.stockLabel, STOCK);
    await typeInto(wrapper, L.countLabel, count);
    await typeAmount(wrapper, L.bookingLabel, 1, "1000");
}

describe("AddBooking (mounted with real Vuetify)", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("saves a typed buy, with the share count as a number, not the typed string", async () => {
        const {wrapper, save, adapters, ok} = await setup();
        await fillBuy(wrapper);

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        const saved = save.mock.calls[0][0];
        expect(saved).toMatchObject({
            cBookDate: "2024-03-01",
            cBookingTypeID: BUY,
            cStockID: STOCK,
            cAccountNumberID: 1,
            cDebit: 1000
        });
        expect(saved.cCount).toBe(10);
        expect(typeof saved.cCount).toBe("number");
        expect(adapters.alertAdapter.feedbackSuccess).toHaveBeenCalled();
        wrapper.unmount();
    });

    describe("saving with Enter", () => {
        /** What the browser does on Enter: it submits the form, and the field keeps the focus. */
        const pressEnter = async (wrapper: Awaited<ReturnType<typeof setup>>["wrapper"]) => {
            await wrapper.find("form").trigger("submit");
            await flushPromises();
        };
        const debitInput = (wrapper: Awaited<ReturnType<typeof setup>>["wrapper"]) =>
            wrapper.findAll("fieldset").find((f) => f.find("legend").text() === L.bookingLabel)!.findAll("input")[1];

        it("has the submit button browsers need for Enter in a form with several fields", async () => {
            const {wrapper} = await setup();
            expect(wrapper.find("form button[type=submit]").attributes("hidden")).toBeDefined();
            wrapper.unmount();
        });

        it("saves the amount still being typed, then starts over in the first field", async () => {
            const {wrapper, save} = await setup();
            await fillBuy(wrapper);
            const debit = debitInput(wrapper);
            debit.element.focus();
            await debit.setValue("2500");

            await pressEnter(wrapper);

            expect(save).toHaveBeenCalledTimes(1);
            expect(save.mock.calls[0][0].cDebit).toBe(2500);
            expect(document.activeElement).toBe(fieldByLabel(wrapper, L.dateLabel).element);
            // The saved amount must not come back into the next booking.
            expect(debitInput(wrapper).element.value).toBe("");
            wrapper.unmount();
        });

        it("saves nothing when invalid, and returns to the same field", async () => {
            const {wrapper, save} = await setup();
            await fillBuy(wrapper, "");
            const debit = debitInput(wrapper);
            debit.element.focus();

            await pressEnter(wrapper);

            expect(save).not.toHaveBeenCalled();
            expect(document.activeElement).toBe(debit.element);
            wrapper.unmount();
        });

        it("does nothing while a message is shown", async () => {
            const {wrapper, save} = await setup();
            await fillBuy(wrapper);
            useAlertsStore().info("title", "message", null);

            await pressEnter(wrapper);

            expect(save).not.toHaveBeenCalled();
            wrapper.unmount();
        });
    });

    it("accepts a fractional share count, as a number", async () => {
        const {wrapper, save, ok} = await setup();
        await fillBuy(wrapper, "2.5");

        await ok();

        expect(save.mock.calls[0][0].cCount).toBe(2.5);
        wrapper.unmount();
    });

    it.each([
        ["empty", ""],
        ["zero", "0"],
        ["negative", "-3"]
    ])("blocks the save when the share count is %s, and shows the rule's message", async (_label, count) => {
        const {wrapper, save, ok} = await setup();
        await fillBuy(wrapper, count);

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(en.validators.countRules.required);
        wrapper.unmount();
    });

    it("blocks the save when an amount has both a credit and a debit, and shows the rule's message", async () => {
        const {wrapper, save, ok} = await setup();
        await fillBuy(wrapper);
        await typeAmount(wrapper, L.bookingLabel, 0, "50");

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(en.validators.creditDebitFieldset.onlyOnePositive);
        wrapper.unmount();
    });

    it.each([
        ["buy", BUY, 0, en.validators.creditDebitFieldset.debitOnly],
        ["sale", SELL, 1, en.validators.creditDebitFieldset.creditOnly]
    ] as const)("blocks a %s with its amount on the wrong side, and shows the rule's message", async (_label, type, side, message) => {
        const {wrapper, save, adapters, ok} = await setup();
        await fillBuy(wrapper);
        await typeAmount(wrapper, L.bookingLabel, 1, "");
        await pickInSelect(wrapper, L.bookingTypeLabel, type);
        await typeAmount(wrapper, L.bookingLabel, side, "1000");

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(adapters.alertAdapter.feedbackError).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(message);
        wrapper.unmount();
    });

    it("notices that the booking type was changed after the amount was typed", async () => {
        const {wrapper, save, ok} = await setup();
        await fillBuy(wrapper);
        await pickInSelect(wrapper, L.bookingTypeLabel, SELL);

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(en.validators.creditDebitFieldset.creditOnly);
        wrapper.unmount();
    });

    it("blocks the save without a booking date", async () => {
        const {wrapper, save, ok} = await setup();
        await fillBuy(wrapper);
        await typeInto(wrapper, L.dateLabel, "");

        await ok();

        expect(save).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("blocks a buy without a company", async () => {
        const {wrapper, save, ok} = await setup();
        await fillBuy(wrapper);
        await pickInSelect(wrapper, L.stockLabel, null);

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(en.validators.stockRules.required);
        wrapper.unmount();
    });

    it("blocks an amount entered as both credit and debit", async () => {
        const {wrapper, save, ok} = await setup();
        await fillBuy(wrapper);
        await typeAmount(wrapper, L.bookingLabel, 0, "5");

        await ok();

        expect(save).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("saves a non-stock booking without asking for a company or count", async () => {
        const {wrapper, save, ok} = await setup();
        await typeInto(wrapper, L.dateLabel, "2024-03-01");
        await pickInSelect(wrapper, L.bookingTypeLabel, DEPOSIT);
        await typeAmount(wrapper, L.bookingLabel, 0, "250");

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toMatchObject({cBookingTypeID: DEPOSIT, cCredit: 250, cStockID: 0, cCount: 0});
        wrapper.unmount();
    });

    // Every amount differs, so a field bound to the wrong column shows up.
    it("saves every dividend field in its own column", async () => {
        const {wrapper, save, ok} = await setup();
        await typeInto(wrapper, L.dateLabel, "2024-05-10");
        await pickInSelect(wrapper, L.bookingTypeLabel, DIVIDEND);
        await pickInSelect(wrapper, L.stockLabel, STOCK);
        await typeInto(wrapper, L.countLabel, "10");
        await typeInto(wrapper, L.exDateLabel, "2024-05-08");
        await typeAmount(wrapper, L.bookingLabel, 0, "100");
        await typeAmount(wrapper, L.taxLabel, 1, "25");
        await typeAmount(wrapper, L.soliLabel, 1, "1.38");
        await typeAmount(wrapper, L.sourceTaxLabel, 0, "15");
        await typeInto(wrapper, L.descriptionLabel, "Dividend 2023");

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toMatchObject({
            cBookDate: "2024-05-10", cExDate: "2024-05-08", cCredit: 100, cDebit: 0, cTax: 25, cSoli: 1.38,
            cSourceTax: -15, cFee: 0, cTransactionTax: 0, cDescription: "Dividend 2023"
        });
        wrapper.unmount();
    });

    it("saves a buy's fee, transaction tax and market place in their own columns", async () => {
        const {wrapper, save, ok} = await setup();
        await fillBuy(wrapper);
        await pickInSelect(wrapper, L.marketPlaceLabel, "XETRA");
        await typeAmount(wrapper, L.feeLabel, 1, "4.90");
        await typeAmount(wrapper, L.transactionTaxLabel, 1, "3");

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toMatchObject({
            cMarketPlace: "XETRA", cFee: 4.9, cTransactionTax: 3, cTax: 0, cSoli: 0, cSourceTax: 0
        });
        wrapper.unmount();
    });

    describe("fields per booking type", () => {
        /** How each role-dependent field appears in the form: a text field label or a fieldset legend. */
        const shown: Record<keyof BookingFieldSet, (_w: Awaited<ReturnType<typeof setup>>["wrapper"]) => boolean> = {
            stock: (w) => w.text().includes(L.stockLabel) && w.text().includes(L.countLabel),
            exDate: (w) => w.text().includes(L.exDateLabel),
            marketPlace: (w) => w.text().includes(L.marketPlaceLabel),
            fee: (w) => legends(w).includes(L.feeLabel),
            tax: (w) => legends(w).includes(L.taxLabel),
            soli: (w) => legends(w).includes(L.soliLabel),
            sourceTax: (w) => legends(w).includes(L.sourceTaxLabel),
            transactionTax: (w) => legends(w).includes(L.transactionTaxLabel)
        };
        const legends = (w: Awaited<ReturnType<typeof setup>>["wrapper"]) =>
            w.findAll("fieldset legend").map((l) => l.text());

        it.each([
            ["Buy", BUY, BOOKING_TYPE_ROLE.BUY],
            ["Sell", SELL, BOOKING_TYPE_ROLE.SELL],
            ["Dividend", DIVIDEND, BOOKING_TYPE_ROLE.DIVIDEND],
            ["Deposit", DEPOSIT, BOOKING_TYPE_ROLE.OTHER]
        ] as const)("a %s booking shows exactly the fields its role has", async (_name, typeId, role) => {
            const {wrapper} = await setup();
            await pickInSelect(wrapper, L.bookingTypeLabel, typeId);

            const expected = bookingFieldsForRole(role);
            for (const field of Object.keys(shown) as (keyof BookingFieldSet)[]) {
                expect(shown[field](wrapper), field).toBe(expected[field]);
            }
            wrapper.unmount();
        });

        it("does not save a fee typed under Buy after switching to a type without fees", async () => {
            const {wrapper, save, ok} = await setup();
            await typeInto(wrapper, L.dateLabel, "2024-03-01");
            await pickInSelect(wrapper, L.bookingTypeLabel, BUY);
            await typeAmount(wrapper, L.feeLabel, 1, "4.90");
            await pickInSelect(wrapper, L.bookingTypeLabel, DEPOSIT);
            await typeAmount(wrapper, L.bookingLabel, 0, "250");

            await ok();

            expect(save).toHaveBeenCalledTimes(1);
            expect(save.mock.calls[0][0]).toMatchObject({cFee: 0, cStockID: 0, cCount: 0});
            wrapper.unmount();
        });
    });
});
