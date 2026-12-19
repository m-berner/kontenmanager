/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";
import {nextTick, ref} from "vue";
import type {createVuetify} from "vuetify";
import {startThemeSync} from "@/adapters/ui/plugins/themeSync";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {setActiveTestPinia} from "@test/pinia";

function fakeVuetify() {
    const name = ref("light");
    const vuetify = {theme: {global: {name}}} as unknown as ReturnType<typeof createVuetify>;
    return {vuetify, name};
}

describe("startThemeSync", () => {
    it("applies the stored skin at once and follows later changes", async () => {
        const pinia = setActiveTestPinia();
        const settings = useSettingsStore(pinia);
        settings.skin = "ocean";
        const {vuetify, name} = fakeVuetify();

        const stop = startThemeSync(pinia, vuetify);
        expect(name.value).toBe("ocean");

        settings.skin = "earth";
        await nextTick();
        expect(name.value).toBe("earth");
        stop();
    });

    it("stops following changes once stopped", async () => {
        const pinia = setActiveTestPinia();
        const settings = useSettingsStore(pinia);
        const {vuetify, name} = fakeVuetify();
        const stop = startThemeSync(pinia, vuetify);
        stop();
        const before = name.value;

        settings.skin = "sky";
        await nextTick();

        expect(name.value).toBe(before);
    });
});
