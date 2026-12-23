/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {setActiveTestPinia} from "@test/pinia";

// The real views pull in the whole UI; the router only needs components.
vi.mock("@/adapters/ui/views/HomeContent.vue", () => ({default: {render: () => null}}));
vi.mock("@/adapters/ui/views/CompanyContent.vue", () => ({default: {render: () => null}}));
vi.mock("@/adapters/ui/views/PrivacyContent.vue", () => ({default: {render: () => null}}));
vi.mock("@/adapters/ui/views/HelpContent.vue", () => ({default: {render: () => null}}));
vi.mock("@/adapters/ui/views/TitleBar.vue", () => ({default: {render: () => null}}));
vi.mock("@/adapters/ui/views/HeaderBar.vue", () => ({default: {render: () => null}}));
vi.mock("@/adapters/ui/views/InfoBar.vue", () => ({default: {render: () => null}}));
vi.mock("@/adapters/ui/views/FooterBar.vue", () => ({default: {render: () => null}}));

// HeaderBar, the company-view guard and InfoBar all read the current view from
// the runtime store, which only this afterEach hook writes.
describe("router", () => {
    it("records every navigation's route name as the current view", async () => {
        setActiveTestPinia();
        const {default: router} = await import("@/adapters/ui/plugins/router");
        const runtime = useRuntimeStore();

        for (const [path, name] of [["/company", "company"], ["/help", "help"], ["/privacy", "privacy"], ["/", "home"]]) {
            await router.push(path as string);
            expect(runtime.getCurrentView).toBe(name);
        }
    });

    // Vuetify refuses the browser's Back while a dialog is open. The bars must
    // then keep matching the page that is still shown.
    it("keeps the current view when a navigation is refused", async () => {
        setActiveTestPinia();
        const {default: router} = await import("@/adapters/ui/plugins/router");
        await router.push("/company");
        const allowAgain = router.beforeEach(() => false);

        await router.push("/help");
        allowAgain();

        expect(router.currentRoute.value.name).toBe("company");
        expect(useRuntimeStore().getCurrentView).toBe("company");
    });

    it("defines the four views and nothing else", async () => {
        const {default: router} = await import("@/adapters/ui/plugins/router");
        expect(router.getRoutes().map((r) => r.name).sort()).toEqual(["company", "help", "home", "privacy"]);
    });
});
