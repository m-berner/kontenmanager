/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";
import {nextTick, ref} from "vue";
import {watchCompanyViewGuard} from "@/adapters/ui/composables/companyViewGuard";

function setup(initial: { ready: boolean; depot: boolean; view: string }) {
    const ready = ref(initial.ready);
    const depot = ref(initial.depot);
    const view = ref(initial.view);
    const leave = vi.fn();
    const stop = watchCompanyViewGuard({
        isInitialized: () => ready.value,
        isDepot: () => depot.value,
        currentView: () => view.value,
        leave
    });
    return {ready, depot, view, leave, stop};
}

describe("watchCompanyViewGuard", () => {
    // Nothing used to navigate away from the company view after switching to
    // an account without a depot.
    it("leaves the company view when the account switches to one without a depot", async () => {
        const {depot, leave} = setup({ready: true, depot: true, view: "company"});

        depot.value = false;
        await nextTick();

        expect(leave).toHaveBeenCalledTimes(1);
    });

    // Before the records load, isDepot is false for every account.
    it("waits for initialization before deciding", async () => {
        const {ready, depot, leave} = setup({ready: false, depot: false, view: "company"});

        depot.value = true;
        ready.value = true;
        await nextTick();

        expect(leave).not.toHaveBeenCalled();
    });

    it("leaves once initialized when the reloaded account has no depot", async () => {
        const {ready, leave} = setup({ready: false, depot: false, view: "company"});

        ready.value = true;
        await nextTick();

        expect(leave).toHaveBeenCalledTimes(1);
    });

    it("leaves other views alone", async () => {
        const {depot, view, leave} = setup({ready: true, depot: true, view: "home"});

        depot.value = false;
        await nextTick();
        view.value = "help";
        await nextTick();

        expect(leave).not.toHaveBeenCalled();
    });
});
