/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The dialogs the app can open by name. */

import {createApp} from "vue";
import {describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import ComponentsPlugin from "@/adapters/ui/plugins/components";

describe("ComponentsPlugin", () => {
    // DialogPort finds a dialog by this name only; a mix-up would open the wrong one.
    it("registers every dialog under its own file name", () => {
        const app = createApp({});
        app.use(ComponentsPlugin);
        const registered = Object.entries(app._context.components)
            .map(([name, component]) => [name, (component as { __name?: string }).__name]);
        const files = Object.keys(import.meta.glob("/src/adapters/ui/components/dialogs/*.vue"))
            .map((path) => path.replace(/^.*\/|\.vue$/g, ""))
            // The frame every dialog is shown in, not a dialog.
            .filter((file) => file !== "DialogPort");

        expect(registered.map(([, file]) => file).sort()).toEqual(files.sort());
        for (const [name, file] of registered) {
            expect(name).toBe(file!.charAt(0).toLowerCase() + file!.slice(1));
        }
    });
});
