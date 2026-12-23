/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Every button must have a name a screen reader can say: its text or an
 * `aria-label`. A tooltip does not count, Vuetify links it as a description.
 */

import type {VueWrapper} from "@vue/test-utils";
import {afterEach, describe, expect, it, vi} from "vitest";
import {createMemoryHistory, createRouter} from "vue-router";

vi.unmock("vuetify");

import {COMPONENTS} from "@/domain/constants";
import AlertOverlay from "@/adapters/ui/components/AlertOverlay.vue";
import DialogPort from "@/adapters/ui/components/DialogPort.vue";
import DynamicList from "@/adapters/ui/components/DynamicList.vue";
import {useAlertsStore} from "@/adapters/ui/stores/alerts";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import HeaderBar from "@/adapters/ui/views/HeaderBar.vue";
import {mountWithApp} from "@test/mount";

/** The names of all buttons on the page, including those in teleported dialogs. */
function buttonNames(): string[] {
    return [...document.querySelectorAll("button")].map(
        (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? ""
    );
}

describe("names of icon buttons", () => {
    let wrapper: VueWrapper | undefined;

    afterEach(() => {
        wrapper?.unmount();
        document.body.innerHTML = "";
    });

    it.each(["home", "company"] as const)("names every header button in the %s view", async (view) => {
        wrapper = await mountWithApp(HeaderBar, {
            inLayout: true,
            plugins: [createRouter({
                history: createMemoryHistory(),
                routes: [{path: "/:any(.*)*", component: {render: () => null}}]
            })],
            beforeMount: () => useRuntimeStore().setCurrentView(view)
        });
        const names = buttonNames();
        expect(names.length).toBeGreaterThan(3);
        expect(names).not.toContain("");
        expect(new Set(names).size).toBe(names.length);
    });

    it("names OK and cancel in a dialog", async () => {
        wrapper = await mountWithApp(DialogPort, {
            beforeMount: () => {
                const runtime = useRuntimeStore();
                runtime.dialogVisibility = true;
                runtime.dialogOk = true;
            }
        });
        const names = [...document.querySelectorAll(".v-dialog .v-card-actions button")]
            .map((b) => b.getAttribute("aria-label"));
        expect(names).toEqual(["OK", "Cancel"]);
    });

    it("names the close button of a message", async () => {
        wrapper = await mountWithApp(AlertOverlay, {
            beforeMount: () => void useAlertsStore().info("title", "message", null)
        });
        expect(buttonNames()).toEqual(["Close"]);
    });

    it("names which entry a remove button removes", async () => {
        wrapper = await mountWithApp(DynamicList, {
            props: {type: COMPONENTS.DYNAMIC_LIST.TYPES.MARKETS, title: "Markets", label: "Market"},
            beforeMount: () => {
                useSettingsStore().markets = ["Frankfurt", "XETRA"];
            }
        });
        expect(buttonNames()).toEqual(["Remove Frankfurt", "Remove XETRA", "Add"]);
    });
});
