/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";

import {BOOKING_TYPE_ROLE} from "@/domain/constants";
import {amountSideForRole, bookingFieldsForRole, isAmountOnWrongSide} from "@/domain/mapping/bookingFields";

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

describe("the side a booking's amount belongs on", () => {
    it.each([
        [BOOKING_TYPE_ROLE.BUY, "debit"],
        [BOOKING_TYPE_ROLE.SELL, "credit"],
        [BOOKING_TYPE_ROLE.DIVIDEND, undefined],
        [BOOKING_TYPE_ROLE.OTHER, undefined],
        [undefined, undefined]
    ] as const)("%s: %s", (role, side) => {
        expect(amountSideForRole(role)).toBe(side);
        expect(isAmountOnWrongSide(role, {cCredit: 5, cDebit: 0})).toBe(side === "debit");
        expect(isAmountOnWrongSide(role, {cCredit: 0, cDebit: 5})).toBe(side === "credit");
        // Shares received for free have no amount.
        expect(isAmountOnWrongSide(role, {cCredit: 0, cDebit: 0})).toBe(false);
    });
});
