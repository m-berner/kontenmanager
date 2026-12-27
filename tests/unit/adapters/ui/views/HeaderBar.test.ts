/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The header's links leave the current view to the router, which knows whether it navigated. */

import {flushPromises} from "@vue/test-utils";
import {afterEach, describe, expect, it, vi} from "vitest";
import {createMemoryHistory, createRouter} from "vue-router";

vi.unmock("vuetify");

import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import HeaderBar from "@/adapters/ui/views/HeaderBar.vue";
import {mountWithApp} from "@test/mount";
import {makeAccountDb} from "@test/usecases";

async function setup() {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{path: "/:any(.*)*", component: {render: () => null}}]
    });
    await router.push("/");
    const wrapper = await mountWithApp(HeaderBar, {
        inLayout: true,
        plugins: [router],
        beforeMount: () => {
            useSettingsStore().activeAccountId = 1;
            useRecordsStore().accounts.add(makeAccountDb({cID: 1, cWithDepot: true}));
        }
    });
    return {wrapper, router};
}

describe("HeaderBar links", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it.each(["ctrlKey", "shiftKey", "metaKey"])("keep the view when a click with %s opens another tab", async (key) => {
        const {wrapper, router} = await setup();

        await wrapper.get("#company").trigger("click", {[key]: true});
        await flushPromises();

        expect(router.currentRoute.value.path).toBe("/");
        expect(useRuntimeStore().getCurrentView).toBe("home");
        expect(wrapper.find("#addBooking").exists()).toBe(true);
        wrapper.unmount();
    });

    it("navigate on a plain click", async () => {
        const {wrapper, router} = await setup();

        await wrapper.get("#company").trigger("click");
        await flushPromises();

        expect(router.currentRoute.value.path).toBe("/company");
        wrapper.unmount();
    });
});
