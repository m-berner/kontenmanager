/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The menu of a table row: what it offers and what a click starts, for the right record. */

import {flushPromises} from "@vue/test-utils";
import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import en from "@/adapters/ui/_locales/en/gui.json";
import DotMenu from "@/adapters/ui/components/DotMenu.vue";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {createHomeMenuItems} from "@/domain/constants";
import {createTestAdapters, mountWithApp} from "@test/mount";

const items = createHomeMenuItems((key) => key);

async function open(recordId: number) {
    const deleteBooking = vi.fn();
    const wrapper = await mountWithApp(DotMenu, {
        adapters: createTestAdapters({repositories: {bookings: {delete: deleteBooking}}}),
        props: {recordId, items}
    });
    const button = wrapper.find("button");
    expect(button.attributes("aria-label")).toBe(en.components.dotMenu.openMenu);
    await button.trigger("click");
    await flushPromises();
    const entries = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
    return {wrapper, entries};
}

afterEach(() => {
    document.body.innerHTML = "";
});

describe("DotMenu", () => {
    it("offers its items, the dangerous ones in the error color", async () => {
        const {wrapper, entries} = await open(4);

        expect(entries.map((entry) => entry.getAttribute("aria-label"))).toEqual(items.map((item) => item.title));
        const danger = items.map((item) => item.variant === "danger");
        expect(danger).toContain(true);
        expect(entries.map((entry) => entry.classList.contains("text-error"))).toEqual(danger);
        wrapper.unmount();
    });

    it("opens the dialog of the clicked item for its own record", async () => {
        const {wrapper, entries} = await open(4);
        const runtime = useRuntimeStore();

        entries[items.findIndex((item) => item.action === "updateBooking")].click();
        await flushPromises();

        expect([runtime.dialogName, runtime.dialogVisibility, runtime.activeId]).toEqual(["updateBooking", true, 4]);
        wrapper.unmount();
    });
});
