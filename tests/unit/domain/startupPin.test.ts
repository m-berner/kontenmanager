/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";

import {formatPinWait, isPin, isStartupPin, pinWaitMs} from "@/domain/startupPin";

describe("startupPin", () => {
    it.each(["0000", "0042", "9876"])("accepts %s", (pin) => {
        expect(isPin(pin)).toBe(true);
    });

    it.each(["", "123", "12345", "12a4", " 123", "1234\n", "١٢٣٤", 1234, null])("refuses %j", (pin) => {
        expect(isPin(pin)).toBe(false);
    });

    it("waits from the fifth wrong PIN on, doubled each time, for 15 minutes at most", () => {
        expect([0, 4, 5, 6, 7, 9, 10, 5000].map((n) => pinWaitMs(n) / 1000)).toEqual([0, 0, 30, 60, 120, 480, 900, 900]);
    });

    it("shows a wait as minutes and seconds, never 0:00 while waiting", () => {
        expect([900_000, 61_000, 30_000, 1, 0].map(formatPinWait)).toEqual(["15:00", "1:01", "0:30", "0:01", "0:00"]);
    });

    it.each([
        null, "1234", {}, {salt: "a", hash: "b", failures: -1, lockedUntil: 0},
        {salt: "a", hash: "b", failures: 0, lockedUntil: NaN}, {salt: "", hash: "b", failures: 0, lockedUntil: 0}
    ])("finds %j damaged", (value) => {
        expect(isStartupPin(value)).toBe(false);
    });
});
