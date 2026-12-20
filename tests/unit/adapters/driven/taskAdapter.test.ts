/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";
import {createTaskAdapter} from "@/adapters/driven/taskAdapter";

describe("TaskService", () => {
    const taskAdapter = createTaskAdapter();

    describe("ensureConnected", () => {
        it("should not throw if connected", () => {
            expect(() => taskAdapter.ensureConnected(true)).not.toThrow();
        });

        it("should throw error if not connected", () => {
            expect(() => taskAdapter.ensureConnected(false, "No connection"))
                .toThrow("No connection");
        });
    });
});
