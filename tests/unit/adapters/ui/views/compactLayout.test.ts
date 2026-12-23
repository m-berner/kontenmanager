/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The bars in a phone-sized window: nothing the full layout offers may be missing. */

import {flushPromises, type VueWrapper} from "@vue/test-utils";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createMemoryHistory, createRouter} from "vue-router";

vi.unmock("vuetify");

import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import HeaderBar from "@/adapters/ui/views/HeaderBar.vue";
import TitleBar from "@/adapters/ui/views/TitleBar.vue";
import {createTestAdapters, mountWithApp} from "@test/mount";
import {makeAccountDb} from "@test/usecases";

const WIDE = 1280;
const PHONE = 393;

describe("layout by window size", () => {
    const original = {width: window.innerWidth, height: window.innerHeight};
    let wrapper: VueWrapper | undefined;

    const resize = (width: number, height = 800) => {
        Object.assign(window, {innerWidth: width, innerHeight: height});
    };
    const mountHeader = (view: "home" | "company") => mountWithApp(HeaderBar, {
        inLayout: true,
        plugins: [createRouter({
            history: createMemoryHistory(),
            routes: [{path: "/:any(.*)*", component: {render: () => null}}]
        })],
        beforeMount: () => useRuntimeStore().setCurrentView(view)
    });
    /** Ids of the actions in the bar, or in the open menu. */
    const actionIds = (selector: string) =>
        [...document.querySelectorAll(selector)].map((el) => el.id).filter((id) => id && id !== "moreActions");
    const openMenu = async () => {
        await wrapper!.find("#moreActions").trigger("click");
        await flushPromises();
    };

    beforeEach(() => resize(PHONE));

    afterEach(() => {
        wrapper?.unmount();
        document.body.innerHTML = "";
        resize(original.width, original.height);
    });

    it.each([
        ["home", ["addBooking"]],
        ["company", ["updateQuote"]]
    ] as const)("keeps one button in the %s view and moves the others to the menu", async (view, primary) => {
        resize(WIDE);
        wrapper = await mountHeader(view);
        const all = actionIds("header button");
        expect(document.querySelector("#moreActions")).toBeNull();
        wrapper.unmount();

        resize(PHONE);
        wrapper = await mountHeader(view);
        expect(actionIds("header button")).toEqual(primary);
        await openMenu();
        const inMenu = actionIds(".v-menu .v-list-item");
        expect([...primary, ...inMenu].sort()).toEqual([...all].sort());
    });

    it("runs the action chosen in the menu", async () => {
        wrapper = await mountHeader("home");
        await openMenu();
        document.querySelector<HTMLElement>("#addAccount")!.click();
        await flushPromises();

        expect(useRuntimeStore().dialogName).toBe("addAccount");
        expect(useRuntimeStore().dialogVisibility).toBe(true);
    });

    it.each([[WIDE, false], [PHONE, true]])("shows one account select at %ipx", async (width, ownRow) => {
        resize(width);
        wrapper = await mountWithApp(TitleBar, {
            adapters: createTestAdapters({fetchAdapter: {fetchIsOk: vi.fn().mockResolvedValue(true)}}),
            inLayout: true,
            beforeMount: () => useRecordsStore().accounts.add(makeAccountDb({cID: 1}))
        });
        expect(wrapper.findAll(".v-select")).toHaveLength(1);
        expect(wrapper.find(".v-toolbar__extension .v-select").exists()).toBe(ownRow);
    });

    it.each([[800, "fixed"], [330, "absolute"]])("places the bar for a height of %ipx", async (height, position) => {
        resize(PHONE, height);
        wrapper = await mountHeader("home");
        expect(wrapper.find<HTMLElement>("header").element.style.position).toBe(position);
    });
});
