/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";

import {COMPONENTS} from "@/domain/constants";
import type {ExchangeData} from "@/domain/types";
import {useDynamicList} from "@/adapters/ui/composables/useDynamicList";
import {isCurrencyPair} from "@/domain/utils/utils";

const {MARKETS, EXCHANGES} = COMPONENTS.DYNAMIC_LIST.TYPES;

function setup(type: string, initial: string[], rates: ExchangeData[] = []) {
    let list = [...initial];
    const persist = vi.fn(async (next: string[]) => {
        list = next;
    });
    const fetchExchangesData = vi.fn().mockResolvedValue(rates);
    const alertAdapter = {feedbackInfo: vi.fn().mockResolvedValue(undefined), feedbackError: vi.fn().mockResolvedValue(undefined)};
    const api = useDynamicList({t: (k) => k, type, list: () => list, persist, fetchExchangesData, alertAdapter});
    return {...api, persist, fetchExchangesData, alertAdapter, current: () => list};
}

const rate = (code: string, value: number) => ({key: code, value}) as unknown as ExchangeData;

describe("useDynamicList", () => {
    describe("markets", () => {
        it("adds a trimmed entry and clears the input", async () => {
            const list = setup(MARKETS, ["XETRA"]);
            list.newItem.value = "  Tradegate ";

            await list.addItem(list.newItem.value);

            expect(list.current()).toEqual(["XETRA", "Tradegate"]);
            expect(list.newItem.value).toBe("");
            expect(list.fetchExchangesData).not.toHaveBeenCalled();
        });

        it.each([["blank", "   "], ["cleared", null]])("ignores a %s input", async (_label, input) => {
            const list = setup(MARKETS, ["XETRA"]);

            await list.addItem(input);

            expect(list.persist).not.toHaveBeenCalled();
            expect(list.alertAdapter.feedbackInfo).not.toHaveBeenCalled();
        });

        it("tells the user about a duplicate and keeps the input", async () => {
            const list = setup(MARKETS, ["XETRA"]);
            list.newItem.value = "XETRA";

            await list.addItem("XETRA");

            expect(list.persist).not.toHaveBeenCalled();
            expect(list.alertAdapter.feedbackInfo).toHaveBeenCalledWith(
                "components.dynamicList.errorTitle",
                "components.dynamicList.duplicate"
            );
            expect(list.newItem.value).toBe("XETRA");
        });

        it("keeps market names' case", async () => {
            const list = setup(MARKETS, []);

            await list.addItem("Xetra");

            expect(list.current()).toEqual(["Xetra"]);
        });
    });

    describe("currency pairs", () => {
        it("uppercases a pair and saves it once the rate source can quote it", async () => {
            const list = setup(EXCHANGES, ["EURUSD"], [rate("EURCHF", 0.94)]);

            await list.addItem("eurchf");

            expect(list.fetchExchangesData).toHaveBeenCalledWith(["EURCHF"]);
            expect(list.current()).toEqual(["EURUSD", "EURCHF"]);
        });

        it("treats a case variant of an existing pair as a duplicate", async () => {
            const list = setup(EXCHANGES, ["EURUSD"]);

            await list.addItem("eurusd");

            expect(list.alertAdapter.feedbackInfo).toHaveBeenCalledWith(
                "components.dynamicList.errorTitle",
                "components.dynamicList.duplicate"
            );
            expect(list.fetchExchangesData).not.toHaveBeenCalled();
        });

        it.each(["EURCHFF", "EUREUR", "EUR-CH", "EUR"])("refuses %s as not a currency pair, before fetching", async (code) => {
            const list = setup(EXCHANGES, []);

            await list.addItem(code);

            expect(list.alertAdapter.feedbackInfo).toHaveBeenCalledWith(
                "components.dynamicList.errorTitle",
                "components.dynamicList.invalidPair"
            );
            expect(list.fetchExchangesData).not.toHaveBeenCalled();
            expect(list.persist).not.toHaveBeenCalled();
        });

        it.each([
            ["no rate", []],
            ["a zero rate", [rate("EURCHF", 0)]],
            ["a non-finite rate", [rate("EURCHF", Number.NaN)]]
        ])("refuses a pair with %s, without saving it", async (_label, rates) => {
            const list = setup(EXCHANGES, [], rates as ExchangeData[]);

            await list.addItem("EURCHF");

            expect(list.alertAdapter.feedbackInfo).toHaveBeenCalledWith(
                "components.dynamicList.errorTitle",
                "components.dynamicList.noRate"
            );
            expect(list.persist).not.toHaveBeenCalled();
            expect(list.isAdding.value).toBe(false);
        });

        it("is busy while the rate is checked", async () => {
            let release!: (_v: ExchangeData[]) => void;
            const list = setup(EXCHANGES, []);
            list.fetchExchangesData.mockReturnValueOnce(new Promise((r) => (release = r)));

            const adding = list.addItem("EURCHF");
            expect(list.isAdding.value).toBe(true);
            release([rate("EURCHF", 0.94)]);
            await adding;

            expect(list.isAdding.value).toBe(false);
        });
    });

    it("reports a failed save and keeps the input", async () => {
        const list = setup(MARKETS, []);
        const err = new Error("quota");
        list.persist.mockRejectedValueOnce(err);
        list.newItem.value = "XETRA";

        await list.addItem("XETRA");

        expect(list.alertAdapter.feedbackError).toHaveBeenCalledWith("components.dynamicList.errorTitle", err, {});
        expect(list.newItem.value).toBe("XETRA");
        expect(list.isAdding.value).toBe(false);
    });

    describe("removeItem", () => {
        it("removes the entry at the index", async () => {
            const list = setup(MARKETS, ["A", "B", "C"]);

            await list.removeItem(1);

            expect(list.current()).toEqual(["A", "C"]);
        });

        it("ignores an index past the end", async () => {
            const list = setup(MARKETS, ["A"]);

            await list.removeItem(3);

            expect(list.persist).not.toHaveBeenCalled();
        });

        it("reports a failed save", async () => {
            const list = setup(MARKETS, ["A"]);
            list.persist.mockRejectedValueOnce(new Error("quota"));

            await list.removeItem(0);

            expect(list.alertAdapter.feedbackError).toHaveBeenCalledTimes(1);
        });
    });
});

describe("isCurrencyPair", () => {
    it.each([
        ["EURUSD", true],
        ["EURCHF", true],
        ["EUREUR", false],
        ["eurusd", false],
        ["EURUS", false],
        ["EURUSDX", false]
    ])("%s -> %s", (code, expected) => {
        expect(isCurrencyPair(code)).toBe(expected);
    });
});
