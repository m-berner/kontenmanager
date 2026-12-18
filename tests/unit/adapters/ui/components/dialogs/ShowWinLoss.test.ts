/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it} from "vitest";
import {setActiveTestPinia} from "@test/pinia";
import {makeBookingDb, makeBookingTypeDb} from "@test/usecases";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";

/**
 * ShowWinLoss.vue reads `records.bookings.winLossByStockId(activeId,
 * records.bookingTypes.items)`. The FIFO math itself is covered in
 * `tests/unit/domain/logic.test.ts`; this pins the wiring the dialog relies on:
 * the store getter resolves Buy/Sell through the account's booking types by
 * role. The row action that opens it is covered in `useMenu.test.ts`.
 */
describe("ShowWinLoss Logic Test", () => {
    beforeEach(() => {
        setActiveTestPinia();
    });

    it("winLossByStockId resolves Buy/Sell via the store's booking types by role", () => {
        const records = useRecordsStore();
        // Deliberately not 1/2: booking-type ids are global, not per-account.
        records.bookingTypes.add(makeBookingTypeDb({cID: 71, cName: "Kauf", cRole: "buy"}));
        records.bookingTypes.add(makeBookingTypeDb({cID: 72, cName: "Verkauf", cRole: "sell"}));
        records.bookings.add(makeBookingDb({
            cID: 1, cStockID: 9, cBookingTypeID: 71, cCount: 10, cDebit: 100, cCredit: 0,
            cBookDate: "2023-01-01"
        }));
        records.bookings.add(makeBookingDb({
            cID: 2, cStockID: 9, cBookingTypeID: 72, cCount: 4, cDebit: 0, cCredit: 70,
            cBookDate: "2024-01-01"
        }));

        const rows = records.bookings.winLossByStockId(9, records.bookingTypes.items);

        // 4 of 10 shares at 10.00 each -> cost 40, proceeds 70.
        expect(rows).toEqual([
            {id: 2, bookDate: "2024-01-01", count: 4, proceeds: 70, winLoss: 30}
        ]);
        // A different stock id sees none of it.
        expect(records.bookings.winLossByStockId(8, records.bookingTypes.items)).toEqual([]);
    });

});
