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

import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {BOOKING_TYPE_ROLE} from "@/domain/constants";
import en from "@/adapters/ui/_locales/en/gui.json";
import AddBooking from "@/adapters/ui/components/dialogs/AddBooking.vue";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {createTestAdapters, mountWithApp, pickInSelect, typeAmount, typeInto} from "@test/mount";
import {createRepositoriesPortMock, makeBookingTypeDb, makeStockDb} from "@test/usecases";

const L = en.components.dialogs.forms.bookingForm;
const BUY = 1;
const DEPOSIT = 3;
const STOCK = 5;

async function setup() {
    const save = vi.fn().mockResolvedValue(9);
    const bookingTypes = [
        makeBookingTypeDb({cID: BUY, cName: "Buy", cRole: BOOKING_TYPE_ROLE.BUY}),
        makeBookingTypeDb({cID: DEPOSIT, cName: "Deposit", cRole: BOOKING_TYPE_ROLE.OTHER})
    ];
    const repositories = createRepositoriesPortMock({
        bookings: {save},
        bookingTypes: {findByAccount: vi.fn().mockResolvedValue(bookingTypes)}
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
});
