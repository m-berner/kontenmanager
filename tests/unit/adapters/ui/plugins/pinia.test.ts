/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The app's Pinia: messages of the alert adapter must reach the store the overlay shows. */

import {describe, expect, it, vi} from "vitest";

import {createAlertAdapter} from "@/adapters/driven/alertAdapter";
import {createAppPinia, type PiniaAdapters} from "@/adapters/ui/plugins/pinia";
import {useAlertsStore} from "@/adapters/ui/stores/alerts";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {BROWSER_STORAGE} from "@/domain/constants";

function setup() {
    const setStorage = vi.fn().mockResolvedValue(undefined);
    const alertAdapter = createAlertAdapter();
    const pinia = createAppPinia({alertAdapter, storageAdapter: () => ({setStorage})} as unknown as PiniaAdapters);
    return {pinia, alertAdapter, setStorage};
}

describe("createAppPinia", () => {
    it("shows the alert adapter's messages through the alerts store", async () => {
        const {pinia, alertAdapter} = setup();

        await alertAdapter.feedbackInfo("Title", "Text", {duration: null});

        expect(useAlertsStore(pinia).currentAlert).toMatchObject({title: "Title", message: "Text"});
    });

    it("gives the stores the browser storage", async () => {
        const {pinia, setStorage} = setup();

        await useSettingsStore(pinia).setSkin("dark");

        expect(setStorage).toHaveBeenCalledWith(BROWSER_STORAGE.SKIN.key, "dark");
    });
});
