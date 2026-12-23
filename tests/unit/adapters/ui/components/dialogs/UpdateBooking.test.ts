/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * UpdateBooking mounted with real Vuetify (W14). Unlike AddBooking, the form
 * starts filled from a stored booking, so these tests also cover the trip
 * from the store into the inputs and back: a value that survives unchanged
 * must be saved unchanged, and an edited share count must be saved as a
 * number. See AddBooking.test.ts for why this layer is tested at all.
 */

import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {BOOKING_TYPE_ROLE} from "@/domain/constants";
import en from "@/adapters/ui/_locales/en/gui.json";
import UpdateBooking from "@/adapters/ui/components/dialogs/UpdateBooking.vue";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {createTestAdapters, fieldByLabel, mountWithApp, typeInto} from "@test/mount";
import {createRepositoriesPortMock, makeBookingDb, makeBookingTypeDb, makeStockDb} from "@test/usecases";

const L = en.components.dialogs.forms.bookingForm;
const BUY = 1;
const STOCK = 5;

const stored = makeBookingDb({
    cID: 42,
    cBookDate: "2024-03-01",
    cBookingTypeID: BUY,
    cStockID: STOCK,
    cAccountNumberID: 1,
    cCount: 10,
    cDebit: 1000,
    cFee: 4.9,
    cMarketPlace: "XETRA",
    cDescription: "first lot"
});

async function setup(booking = stored) {
    const save = vi.fn().mockResolvedValue(booking.cID);
    const bookingTypes = [makeBookingTypeDb({cID: BUY, cName: "Buy", cRole: BOOKING_TYPE_ROLE.BUY})];
    const repositories = createRepositoriesPortMock({
        bookings: {
            save,
            findById: vi.fn().mockResolvedValue(booking),
            findByStock: vi.fn().mockResolvedValue([booking])
        },
        bookingTypes: {
            findByAccount: vi.fn().mockResolvedValue(bookingTypes),
            findById: vi.fn(async (id: number) => bookingTypes.find((bt) => bt.cID === id) ?? null)
        },
        stocks: {findById: vi.fn(async (id: number) => (id === STOCK ? makeStockDb({cID: STOCK}) : null))}
    });
    const adapters = createTestAdapters({repositories});
    const wrapper = await mountWithApp(UpdateBooking, {
        adapters,
        beforeMount: () => {
            useSettingsStore().activeAccountId = 1;
            const records = useRecordsStore();
            for (const bt of bookingTypes) records.bookingTypes.add(bt);
            records.stocks.add(makeStockDb({cID: STOCK, cCompany: "SAP SE", cAccountNumberID: 1}));
            records.bookings.add(booking);
            useRuntimeStore().activeId = booking.cID;
        }
    });
    const ok = () => (wrapper.vm as unknown as { onClickOk: () => Promise<void> }).onClickOk();
    return {wrapper, save, adapters, ok};
}

describe("UpdateBooking (mounted with real Vuetify)", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("shows the stored booking in the inputs", async () => {
        const {wrapper} = await setup();

        expect(fieldByLabel(wrapper, L.dateLabel).element.value).toBe("2024-03-01");
        expect(fieldByLabel(wrapper, L.countLabel).element.value).toBe("10");
        wrapper.unmount();
    });

    it("saves an unchanged booking unchanged", async () => {
        const {wrapper, save, ok} = await setup();

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0]).toMatchObject({
            cID: 42,
            cBookDate: "2024-03-01",
            cBookingTypeID: BUY,
            cStockID: STOCK,
            cCount: 10,
            cDebit: 1000,
            cFee: 4.9,
            cMarketPlace: "XETRA",
            cDescription: "first lot"
        });
        wrapper.unmount();
    });

    it("saves an edited share count as a number", async () => {
        const {wrapper, save, ok} = await setup();
        await typeInto(wrapper, L.countLabel, "12");

        await ok();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][0].cCount).toBe(12);
        expect(typeof save.mock.calls[0][0].cCount).toBe("number");
        wrapper.unmount();
    });

    it("blocks the save when the share count is cleared, and shows the rule's message", async () => {
        const {wrapper, save, ok} = await setup();
        await typeInto(wrapper, L.countLabel, "");

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(en.validators.countRules.required);
        wrapper.unmount();
    });

    it("reports a missing record and saves nothing", async () => {
        const save = vi.fn();
        const adapters = createTestAdapters({repositories: createRepositoriesPortMock({bookings: {save}})});
        // The row is gone by the time the dialog opens: nothing in the store has id 999.
        const again = await mountWithApp(UpdateBooking, {
            adapters,
            beforeMount: () => {
                useRuntimeStore().activeId = 999;
            }
        });

        expect(adapters.alertAdapter.feedbackError).toHaveBeenCalledWith(
            en.components.dialogs.updateBooking.title,
            "xx_missing_record",
            {data: {activeId: 999}}
        );
        expect(save).not.toHaveBeenCalled();
        again.unmount();
    });
});
