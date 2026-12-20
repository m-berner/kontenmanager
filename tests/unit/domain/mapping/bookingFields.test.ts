/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";

import {BOOKING_TYPE_ROLE} from "@/domain/constants";
import {bookingFieldsForRole} from "@/domain/mapping/bookingFields";

describe("bookingFieldsForRole", () => {
    it.each([
        [BOOKING_TYPE_ROLE.BUY, ["stock", "marketPlace", "fee", "transactionTax"]],
        [BOOKING_TYPE_ROLE.SELL, ["stock", "marketPlace", "fee", "tax", "soli", "sourceTax"]],
        [BOOKING_TYPE_ROLE.DIVIDEND, ["stock", "exDate", "tax", "soli", "sourceTax"]],
        [BOOKING_TYPE_ROLE.OTHER, []],
        [undefined, []]
    ] as const)("%s has exactly %j", (role, expected) => {
        const fields = bookingFieldsForRole(role);
        const present = Object.entries(fields).filter(([, on]) => on).map(([name]) => name);

        expect(present.sort()).toEqual([...expected].sort());
    });
});
