/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";

import {BROWSER_STORAGE} from "@/domain/constants";
import {pickBackupSettings} from "@/domain/importExport/backupSettings";

const DEFAULTS = Object.fromEntries(Object.values(BROWSER_STORAGE).map(({key, value}) => [key, value]));
/** Describe one browser profile, not a choice of the user. */
const NOT_IN_BACKUP = ["sActiveAccountId", "sDebugLogs", "sLastExport", "sLastFxRates"];

describe("pickBackupSettings", () => {
    // Fails when a new setting is added without deciding whether it belongs in
    // a backup, and when a default value would not survive one.
    it("carries every setting except the ones that belong to a browser profile", () => {
        const expected = {...DEFAULTS};
        for (const key of NOT_IN_BACKUP) delete expected[key];

        expect(pickBackupSettings(DEFAULTS)).toEqual(expected);
    });

    it.each([undefined, null, "text", 5, [], {}])("finds nothing in %j", (source) => {
        expect(pickBackupSettings(source)).toEqual({});
    });

    it("leaves out unknown values and values of the wrong type", () => {
        expect(pickBackupSettings({
            sSkin: "forest", sCurrency: "XXX", sService: "toString", sBookingsPerPage: "9", sSumsPerPage: 500,
            sMarkets: "XETRA", other: 1
        })).toEqual({});
    });

    it("keeps the valid entries of a list, each once", () => {
        expect(pickBackupSettings({
            sExchanges: ["EURCHF", "EURCHF", "EUREUR", "eurusd", 7],
            sIndexes: ["dax", "toString", "gone"],
            sMaterials: ["au", null],
            sMarkets: ["XETRA", " "]
        })).toEqual({sExchanges: ["EURCHF"], sIndexes: ["dax"], sMaterials: ["au"], sMarkets: ["XETRA"]});
    });

    it("keeps an empty list, which is a choice too", () => {
        expect(pickBackupSettings({sIndexes: []})).toEqual({sIndexes: []});
    });
});
