/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {type App, createApp} from "vue";
import {afterEach, beforeEach, describe, expect, it, type MockInstance, vi} from "vitest";

import {installUnhandledRejectionLogger, installVueGlobalHandlers} from "@/adapters/ui/entrypoints/errorHandling";

/**
 * Installing an `errorHandler` turns Vue's own console report off, so a silent
 * handler would hide every component error in a release build, where `log()`
 * prints nothing.
 */
describe("entrypoints/errorHandling", () => {
    let consoleError: MockInstance;

    beforeEach(() => {
        consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const handlerOf = (app: App) => app.config.errorHandler as (_err: unknown, _vm: null, _info: string) => void;

    it("reports a component error on the console, with the stack", () => {
        const app = createApp({});
        installVueGlobalHandlers(app, "app");
        const err = new Error("boom");

        handlerOf(app)(err, null, "setup function");

        expect(consoleError).toHaveBeenCalledWith(
            "ENTRYPOINTS app: errorHandler",
            {message: "boom", info: "setup function", stack: err.stack}
        );
    });

    it.each([["text", "text"], [null, "null"], [undefined, "undefined"]])(
        "reports a thrown %s, which is no Error, without failing itself", (thrown, message) => {
            const app = createApp({});
            installVueGlobalHandlers(app, "options");

            handlerOf(app)(thrown, null, "render");

            expect(consoleError).toHaveBeenCalledWith(
                "ENTRYPOINTS options: errorHandler",
                {message, info: "render", stack: undefined}
            );
        }
    );

    it("reports an unhandled promise rejection on the console", () => {
        installUnhandledRejectionLogger("app");
        const reason = new Error("rejected");

        window.dispatchEvent(Object.assign(new Event("unhandledrejection"), {reason}));

        expect(consoleError).toHaveBeenCalledWith("ENTRYPOINTS app: unhandledrejection", {reason});
    });
});
