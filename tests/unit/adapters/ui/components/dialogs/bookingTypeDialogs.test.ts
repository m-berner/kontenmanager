/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** Adding, renaming and deleting a booking type, through the real form. */

import type {VueWrapper} from "@vue/test-utils";
import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import {VSelect, VTextField} from "vuetify/components";

import {BOOKING_TYPE_ROLE} from "@/domain/constants";
import en from "@/adapters/ui/_locales/en/gui.json";
import AddBookingType from "@/adapters/ui/components/dialogs/AddBookingType.vue";
import DeleteBookingType from "@/adapters/ui/components/dialogs/DeleteBookingType.vue";
import UpdateBookingType from "@/adapters/ui/components/dialogs/UpdateBookingType.vue";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {createTestAdapters, fieldByLabel, mountWithApp, pickInSelect, typeInto} from "@test/mount";
import {createRepositoriesPortMock, makeAccountDb, makeBookingDb, makeBookingTypeDb} from "@test/usecases";

const D = en.components.dialogs;
const V = en.validators.nameRules;
const SELECT = D.updateBookingType.bookingTypeLabel;

const RENT = makeBookingTypeDb({cID: 11, cName: "Rent"});
const FEES = makeBookingTypeDb({cID: 12, cName: "Fees"});
const BUY = makeBookingTypeDb({cID: 13, cName: "Buy", cRole: BOOKING_TYPE_ROLE.BUY});

async function setup(component: typeof AddBookingType | typeof UpdateBookingType | typeof DeleteBookingType, stored?: Array<typeof RENT>) {
    const types = [RENT, FEES, BUY];
    const save = vi.fn().mockResolvedValue(20);
    const remove = vi.fn().mockResolvedValue(undefined);
    const adapters = createTestAdapters({
        repositories: createRepositoriesPortMock({
            bookingTypes: {
                save,
                delete: remove,
                findByAccount: vi.fn().mockResolvedValue(stored ?? types),
                findById: vi.fn(async (id: number) => types.find((type) => type.cID === id) ?? null)
            }
        })
    });
    const wrapper = await mountWithApp(component, {
        adapters,
        beforeMount: () => {
            const records = useRecordsStore();
            useSettingsStore().activeAccountId = 1;
            // The id of the row last acted on. It belongs to a booking, not to a type.
            useRuntimeStore().activeId = RENT.cID;
            useRuntimeStore().dialogVisibility = true;
            records.accounts.add(makeAccountDb({cID: 1, cWithDepot: true}));
            for (const type of types) records.bookingTypes.add({...type});
        }
    });
    const ok = () => (wrapper.vm as unknown as { onClickOk: () => Promise<void> }).onClickOk();
    const names = () => useRecordsStore().bookingTypes.items.map((type) => type.cName).sort();
    return {wrapper, save, remove, alerts: adapters.alertAdapter, ok, names};
}

const nameFields = (wrapper: VueWrapper) =>
    wrapper.findAllComponents(VTextField).filter((field) => field.props("label") !== SELECT);

afterEach(() => {
    document.body.innerHTML = "";
});

describe("AddBookingType", () => {
    it("saves the name for the active account and clears the field for the next one", async () => {
        const {wrapper, save, alerts, ok, names} = await setup(AddBookingType);
        await typeInto(wrapper, D.addBookingType.title, "Salary");

        await ok();

        expect(save.mock.calls[0][0]).toEqual({
            cName: "Salary", cAccountNumberID: 1, cRole: BOOKING_TYPE_ROLE.OTHER
        });
        expect(names()).toContain("Salary");
        expect(alerts.feedbackSuccess).toHaveBeenCalledTimes(1);
        expect(fieldByLabel(wrapper, D.addBookingType.title).element.value).toBe("");
        // Open for the next entry.
        expect(useRuntimeStore().dialogVisibility).toBe(true);
        wrapper.unmount();
    });

    it("refuses a name that exists, whatever its case, and keeps what was typed", async () => {
        const {wrapper, save, alerts, ok} = await setup(AddBookingType);
        await typeInto(wrapper, D.addBookingType.title, "RENT");

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(alerts.feedbackInfo).toHaveBeenCalledWith(
            D.addBookingType.title, D.addBookingType.messages.duplicate, {rateLimitMs: 0}
        );
        expect(fieldByLabel(wrapper, D.addBookingType.title).element.value).toBe("RENT");
        wrapper.unmount();
    });

    it.each([
        ["no name", "", V.required],
        ["a single letter", "R", V.length],
        ["33 letters", "R".repeat(33), V.length],
        ["a name that starts with a sign", "-Rent", V.begin]
    ])("saves nothing with %s, and says why", async (_name, typed, message) => {
        const {wrapper, save, ok} = await setup(AddBookingType);
        await typeInto(wrapper, D.addBookingType.title, typed);

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(message);
        wrapper.unmount();
    });
});

describe("UpdateBookingType", () => {
    // `runtime.activeId` equals the id of "Rent" here: preselecting it would rename the wrong type.
    it("starts with no type chosen, and asks for one", async () => {
        const {wrapper, save, alerts, ok} = await setup(UpdateBookingType);
        expect(wrapper.findComponent(VSelect).props("modelValue")).not.toBe(RENT.cID);
        expect(nameFields(wrapper)).toHaveLength(0);

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(alerts.feedbackInfo).toHaveBeenCalledWith(
            D.updateBookingType.title, D.updateBookingType.messages.noSelection
        );
        wrapper.unmount();
    });

    it("lists the types alphabetically", async () => {
        const {wrapper} = await setup(UpdateBookingType);
        const items = wrapper.findComponent(VSelect).props("items") as Array<{ cName: string }>;
        expect(items.map((item) => item.cName)).toEqual(["Buy", "Fees", "Rent"]);
        wrapper.unmount();
    });

    it("renames the chosen type, keeps its role, and closes", async () => {
        const {wrapper, save, alerts, ok, names} = await setup(UpdateBookingType);
        await pickInSelect(wrapper, SELECT, BUY.cID);
        expect(fieldByLabel(wrapper, D.updateBookingType.title).element.value).toBe("Buy");
        await typeInto(wrapper, D.updateBookingType.title, "Purchase");

        await ok();

        expect(save.mock.calls[0][0]).toEqual({...BUY, cName: "Purchase"});
        expect(names()).toEqual(["Fees", "Purchase", "Rent"]);
        expect(alerts.feedbackSuccess).toHaveBeenCalledTimes(1);
        expect(useRuntimeStore().dialogVisibility).toBe(false);
        wrapper.unmount();
    });

    it("refuses the name of another type, but not the type's own", async () => {
        const {wrapper, save, alerts, ok} = await setup(UpdateBookingType);
        await pickInSelect(wrapper, SELECT, RENT.cID);
        await typeInto(wrapper, D.updateBookingType.title, "fees");
        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(alerts.feedbackInfo).toHaveBeenCalledWith(
            D.updateBookingType.title, D.updateBookingType.messages.duplicate
        );

        await typeInto(wrapper, D.updateBookingType.title, "rent");
        await ok();
        expect(save.mock.calls[0][0]).toEqual({...RENT, cName: "rent"});
        wrapper.unmount();
    });

    // The list on screen can be older than the database.
    it.each([
        ["another type has the same role", [BUY, makeBookingTypeDb({cID: 14, cName: "Buy 2", cRole: BOOKING_TYPE_ROLE.BUY})],
            D.updateBookingType.messages.roleConflict],
        ["the stored type has another role", [{...BUY, cRole: BOOKING_TYPE_ROLE.OTHER}],
            D.updateBookingType.messages.roleProtected]
    ])("saves nothing when %s, and says why", async (_name, stored, message) => {
        const {wrapper, save, alerts, ok} = await setup(UpdateBookingType, stored);
        await pickInSelect(wrapper, SELECT, BUY.cID);
        await typeInto(wrapper, D.updateBookingType.title, "Purchase");

        await ok();

        expect(save).not.toHaveBeenCalled();
        expect(alerts.feedbackInfo).toHaveBeenCalledWith(D.updateBookingType.title, message);
        expect(alerts.feedbackSuccess).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("saves nothing after the choice was cleared", async () => {
        const {wrapper, save, ok} = await setup(UpdateBookingType);
        await pickInSelect(wrapper, SELECT, RENT.cID);
        const select = wrapper.findComponent(VSelect);
        select.vm.$emit("click:clear");
        await pickInSelect(wrapper, SELECT, null);
        expect(nameFields(wrapper)).toHaveLength(0);

        await ok();

        expect(save).not.toHaveBeenCalled();
        wrapper.unmount();
    });
});

describe("DeleteBookingType", () => {
    it("deletes the chosen type and closes", async () => {
        const {wrapper, remove, ok, names} = await setup(DeleteBookingType);
        expect(nameFields(wrapper)).toHaveLength(0);
        await pickInSelect(wrapper, SELECT, RENT.cID);

        await ok();

        expect(remove).toHaveBeenCalledWith(RENT.cID);
        expect(names()).toEqual(["Buy", "Fees"]);
        expect(useRuntimeStore().dialogVisibility).toBe(false);
        wrapper.unmount();
    });

    it.each([
        ["no type is chosen", null, "noSelection"],
        ["bookings use the type", FEES.cID, "noDelete"],
        ["the depot needs the type", BUY.cID, "roleProtected"]
    ] as const)("deletes nothing when %s, and says so", async (_name, id, message) => {
        const {wrapper, remove, alerts, ok, names} = await setup(DeleteBookingType);
        useRecordsStore().bookings.add(makeBookingDb({cID: 1, cBookingTypeID: FEES.cID}));
        if (id !== null) await pickInSelect(wrapper, SELECT, id);

        await ok();

        expect(remove).not.toHaveBeenCalled();
        expect(names()).toEqual(["Buy", "Fees", "Rent"]);
        expect(alerts.feedbackInfo).toHaveBeenCalledWith(
            D.deleteBookingType.title, D.deleteBookingType.messages[message]
        );
        expect(useRuntimeStore().dialogVisibility).toBe(true);
        wrapper.unmount();
    });
});
