/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, describe, expect, it, vi} from "vitest";
import {
    compareBookingsNewestFirst,
    compareIsoDateDesc,
    detectNumberFormat,
    isoDate,
    localIsoDate,
    isValidISODate,
    log,
    normalizeNumber,
    round2,
    setRuntimeDebugLogs,
    toNumber,
    utcDate,
    winLossClass
} from "@/domain/utils/utils";
import {normalizeBookingTypeName} from "@/domain/validation/validators";
import {ERROR_DEFINITIONS, isAppError} from "@/domain/errors";
import type {AppError} from "@/domain/types";

describe("DomainUtils: dates", () => {
    it("utcDate should return midnight UTC for a valid ISO date", () => {
        const d = utcDate("2026-02-02");
        expect(d.toISOString()).toBe("2026-02-02T00:00:00.000Z");
    });

    it("utcDate should throw AppError for an invalid ISO date", () => {
        expect(() => utcDate("2026-13-40")).toThrow();
        try {
            utcDate("2026-13-40");
        } catch (e) {
            expect(isAppError(e)).toBe(true);
            expect((e as AppError).code).toBe(ERROR_DEFINITIONS.UTILS.A.CODE);
        }
    });

    it("localIsoDate uses the local calendar day, not the UTC day", () => {
        // Local constructor: 00:30 on Jan 2 on whatever clock the test runs on.
        expect(localIsoDate(new Date(2026, 0, 2, 0, 30))).toBe("2026-01-02");
        expect(localIsoDate(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
    });

    it("isoDate should return YYYY-MM-DD for a valid timestamp", () => {
        const ms = Date.UTC(2026, 1, 2); // 2026-02-02T00:00:00.000Z
        expect(isoDate(ms)).toBe("2026-02-02");
    });

    it("isoDate should throw on an invalid timestamp", () => {
        expect(() => isoDate(Number.NaN)).toThrow();
        try {
            isoDate(Number.NaN);
        } catch (e) {
            expect(isAppError(e)).toBe(true);
            expect((e as AppError).code).toBe(ERROR_DEFINITIONS.UTILS.B.CODE);
        }
    });

    it("isValidISODate should validate correctly", () => {
        expect(isValidISODate("2026-02-02")).toBe(true);
        expect(isValidISODate("2026-13-40")).toBe(false);
        expect(isValidISODate("")).toBe(false);
    });

    it("isValidISODate accepts exactly YYYY-MM-DD with a real day (char-by-char parser)", () => {
        for (const valid of ["2024-02-29", "2000-02-29", "2023-12-31", "2024-04-30", "0004-02-29"]) {
            expect(isValidISODate(valid)).toBe(true);
        }
        for (const invalid of [
            "2023-02-29", "1900-02-29", "2024-04-31", "2024-00-10", "2024-01-00",
            "2024-1-01", "2024/01/01", " 2024-01-1", "2024-01-01 ", "2024-01-0a",
            "２０２４-01-01", "2024-01-01T00:00:00Z"
        ]) {
            expect(isValidISODate(invalid)).toBe(false);
        }
    });

    it("does not remap four-digit years below 0100 the way `Date.UTC` does", () => {
        // Regression test: both utcDate and parseISODateParts passed the parsed
        // year straight to Date.UTC, which coerces any year in 0-99 to
        // 1900 + year (ECMA-262). DATE.ISO_DATE_REGEX accepts a four-digit
        // year, so "0050-01-01" came back as 1950, and "0004-02-29" was
        // validated against 1904's calendar rather than year 4's. Unreachable
        // through the type="date" pickers, but reachable through a hand-edited
        // backup, which validateBooking's normalizeDate would then accept and
        // store misread.
        expect(utcDate("0050-01-01").getUTCFullYear()).toBe(50);
        expect(utcDate("0004-02-29").getUTCFullYear()).toBe(4);

        // Year 4 is a leap year, and so is 1904 — but the check must now be
        // made against the real year, not the remapped one.
        expect(isValidISODate("0004-02-29")).toBe(true);
        // Year 1900 is NOT a leap year; year 0 IS (divisible by 400). The old
        // code mapped 0000 -> 1900 and therefore rejected this valid date.
        expect(isValidISODate("0000-02-29")).toBe(true);

        // Ordinary dates are untouched.
        expect(utcDate("2026-08-06").toISOString().substring(0, 10)).toBe("2026-08-06");
        expect(utcDate("1970-01-01").getTime()).toBe(0);
        expect(isValidISODate("2026-02-29")).toBe(false);
    });
});

describe("DomainUtils: numbers and parsing", () => {
    // The EPSILON nudge exists for these: 1.005 is stored as 1.00499999…, so a
    // plain Math.round(x * 100) / 100 rounds it down to 1.
    it("round2 rounds binary-representation half cents up", () => {
        expect(round2(1.005)).toBe(1.01);
        expect(round2(2.675)).toBe(2.68);
        expect(round2(10.125)).toBe(10.13);
    });

    it("round2 rounds ordinary values to two decimals", () => {
        expect(round2(1.004)).toBe(1);
        expect(round2(0.1 + 0.2)).toBe(0.3);
        expect(round2(-2.5)).toBe(-2.5);
        expect(round2(0)).toBe(0);
    });

    // toBe uses Object.is, so it tells -0 (shown as "-0,00 €") from 0.
    it("round2 never returns negative zero", () => {
        expect(round2(100.1 - 70.05 - 30.05)).toBe(0);
        expect(round2(-0)).toBe(0);
        expect(round2(-0.01)).toBe(-0.01);
    });

    it("round2 passes non-finite values through", () => {
        expect(round2(Number.NaN)).toBeNaN();
        expect(round2(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
    });

    it("toNumber should parse the DE format", () => {
        expect(toNumber("1.234,56", {locale: "de"})).toBeCloseTo(
            1234.56,
            6
        );
    });

    it("toNumber should parse the EN format", () => {
        expect(toNumber("1,234.56", {locale: "en"})).toBeCloseTo(
            1234.56,
            6
        );
    });

    it("toNumber should parse percentage and whitespace", () => {
        expect(toNumber("  25%\t ")).toBe(25);
    });

    it("toNumber should auto-detect the number format", () => {
        // Only dots -> en
        expect(toNumber("1234.5")).toBeCloseTo(1234.5, 6);
        // Comma near the end -> de
        expect(toNumber("1,23")).toBeCloseTo(1.23, 6);
    });

    it("toNumber should return fallback and optionally throw on error", () => {
        expect(toNumber("xx", {fallback: 7})).toBe(7);
        expect(() => toNumber("xx", {throwOnError: true})).toThrow();
        try {
            toNumber("xx", {throwOnError: true});
        } catch (e) {
            expect(isAppError(e)).toBe(true);
            expect((e as AppError).code).toBe(ERROR_DEFINITIONS.UTILS.C.CODE);
        }
    });

    it("detectNumberFormat should determine locale heuristically", () => {
        expect(detectNumberFormat("1.234")).toBe("en");
        expect(detectNumberFormat("1,234")).toBe("de");
        expect(detectNumberFormat("1,234.56")).toBe("en");
        expect(detectNumberFormat("1.234,56")).toBe("de");
    });

    // English grouping has exactly 3 digits after each comma, so a lone comma
    // followed by more digits is always a decimal fraction.
    it("detectNumberFormat should read a lone comma with 4+ fraction digits as German decimal", () => {
        expect(detectNumberFormat("1,3105")).toBe("de");
        expect(detectNumberFormat("0,12345")).toBe("de");
        expect(toNumber("0,12345")).toBe(0.12345);
    });

    it("detectNumberFormat should treat multi-comma grouping as US thousands, not German decimal", () => {
        expect(detectNumberFormat("1,234,567")).toBe("en");
        expect(detectNumberFormat("12,345,678")).toBe("en");
    });

    it("toNumber should auto-detect multi-comma US thousands-grouped values without corrupting them", () => {
        expect(toNumber("1,234,567")).toBe(1234567);
    });

    it("normalizeNumber should transform to parseFloat-friendly string", () => {
        expect(normalizeNumber("1.234,56", "de")).toBe("1234.56");
        expect(normalizeNumber("1,234.56", "en")).toBe("1234.56");
    });
});

describe("DomainUtils: strings and collections", () => {
    it("normalizeBookingTypeName should trim/collapse", () => {
        expect(normalizeBookingTypeName("  Foo   BAR  ")).toBe(
            "Foo BAR"
        );
    });

});

describe("DomainUtils: compareIsoDateDesc", () => {
    it("orders valid dates newest first", () => {
        expect(compareIsoDateDesc("2024-01-02", "2024-01-01")).toBeLessThan(0);
        expect(compareIsoDateDesc("2024-01-01", "2024-01-02")).toBeGreaterThan(0);
        expect(compareIsoDateDesc("2024-01-01", "2024-01-01")).toBe(0);
    });

    it("never returns NaN, for any combination of unparseable inputs", () => {
        // The whole point: `new Date(...)` subtraction returned NaN for these, and a
        // NaN comparator leaves the sort result arbitrary for the ENTIRE array.
        // `-Infinity - -Infinity` is also NaN, so two blank dates have to be
        // handled without subtraction too.
        for (const [a, b] of [
            ["", "2024-01-01"],
            ["2024-01-01", ""],
            ["", ""],
            ["not-a-date", "2024-01-01"],
            ["not-a-date", "also-not-a-date"]
        ]) {
            expect(Number.isNaN(compareIsoDateDesc(a, b))).toBe(false);
        }
    });

    it("sorts dateless entries last and leaves the valid ones correctly ordered", () => {
        const input = ["", "2020-01-01", "2024-01-01", ""];
        expect([...input].sort(compareIsoDateDesc)).toEqual([
            "2024-01-01",
            "2020-01-01",
            "",
            ""
        ]);
    });

    it("treats a non-ISO date the engine can parse as undated, like isValidISODate does", () => {
        // `new Date("2024-6-1")` is a real date to the engine, but the rest of
        // the app (year grouping, import normalization) calls it undated. The
        // sort must agree, or a backup round trip reorders FIFO lots.
        for (const loose of ["2024-6-1", "2024/06/01", "June 1, 2024"]) {
            expect(compareIsoDateDesc(loose, "")).toBe(0);
            expect(compareIsoDateDesc(loose, "2020-01-01")).toBeGreaterThan(0);
        }
    });

    it("produces the same order regardless of the input permutation", () => {
        // A NaN comparator made the result depend on the starting order.
        const a = ["2020-01-01", "", "2024-01-01"];
        const b = ["", "2024-01-01", "2020-01-01"];
        expect([...a].sort(compareIsoDateDesc)).toEqual([...b].sort(compareIsoDateDesc));
    });
});

describe("DomainUtils: winLossClass", () => {
    it("marks a negative value red", () => {
        expect(winLossClass(-0.01)).toBe("color-red font-weight-bold");
    });

    it("assigns NO color to non-negative values so they inherit the active theme", () => {
        // `color-black` is a literal `color: black`. The user-selectable `dark`
        // theme paints surfaces #23222B, so every gain used to be
        // black-on-near-black (~1.2:1) — invisible — while losses stayed red and
        // legible. Inheriting the theme's on-surface color fixes all six themes.
        //
        // A caller may still be free to use `color-black` — CompanyContent's
        // mValue cell is, because style.css hardcodes that row's background —
        // but this helper cannot know that, so it must stay theme-neutral.
        expect(winLossClass(0)).toBe("font-weight-bold");
        expect(winLossClass(12.5)).toBe("font-weight-bold");
        expect(winLossClass(0)).not.toContain("color-");
    });
});

describe("DomainUtils: log", () => {
    // `runtimeDebugLogs` is a module-level singleton (there's no store/DI seam
    // in the domain layer to reset it through), so every test that flips it on
    // must flip it back off, or it leaks into whichever test runs next.
    afterEach(() => {
        setRuntimeDebugLogs(false);
    });

    it("stays silent by default — no dev mode, no VITE_DEBUG_LOGS, no runtime flag", () => {
        const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);

        log("STORES settings: init");

        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });

    it("setRuntimeDebugLogs(true) re-enables logging without a rebuild", () => {
        const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);

        setRuntimeDebugLogs(true);
        log("STORES settings: init");

        expect(spy).toHaveBeenCalledTimes(1);
        spy.mockRestore();
    });

    it("colors a recognized leading layer tag, leaving the rest of the message as-is", () => {
        setRuntimeDebugLogs(true);
        const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);

        log("STORES settings: init");

        expect(spy).toHaveBeenCalledTimes(1);
        const [text, style1, style2] = spy.mock.calls[0] as string[];
        expect(text).toBe("%cSTORES%c settings: init");
        expect(style1).toContain("color:");
        expect(style2).toContain("color:inherit");
        spy.mockRestore();
    });

    it("leaves a message with no recognized tag untouched — no stray %c placeholders", () => {
        setRuntimeDebugLogs(true);
        const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);

        log("UNKNOWN_TAG something happened");

        expect(spy).toHaveBeenCalledWith("UNKNOWN_TAG something happened");
        spy.mockRestore();
    });

    it("collapses a structured object payload into a console.group instead of appending it inline", () => {
        setRuntimeDebugLogs(true);
        const group = vi.spyOn(console, "groupCollapsed").mockImplementation(() => undefined);
        const groupEnd = vi.spyOn(console, "groupEnd").mockImplementation(() => undefined);
        const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);

        log("STORES settings: init", {skin: "ocean"});

        expect(group).toHaveBeenCalledTimes(1);
        expect(consoleLog).toHaveBeenCalledWith({skin: "ocean"});
        expect(groupEnd).toHaveBeenCalledTimes(1);

        group.mockRestore();
        groupEnd.mockRestore();
        consoleLog.mockRestore();
    });

    it("renders an array of records as a console.table inside the group", () => {
        setRuntimeDebugLogs(true);
        const group = vi.spyOn(console, "groupCollapsed").mockImplementation(() => undefined);
        const groupEnd = vi.spyOn(console, "groupEnd").mockImplementation(() => undefined);
        const table = vi.spyOn(console, "table").mockImplementation(() => undefined);

        const rows = [{id: 1}, {id: 2}];
        log("STORES stocks: loaded", rows);

        expect(table).toHaveBeenCalledWith(rows);
        expect(group).toHaveBeenCalledTimes(1);
        expect(groupEnd).toHaveBeenCalledTimes(1);

        group.mockRestore();
        groupEnd.mockRestore();
        table.mockRestore();
    });

    it("keeps an Error payload inline rather than collapsing it — it should be seen immediately", () => {
        setRuntimeDebugLogs(true);
        const group = vi.spyOn(console, "groupCollapsed").mockImplementation(() => undefined);
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

        const err = new Error("boom");
        log("STORES settings: init error", err, "error");

        expect(group).not.toHaveBeenCalled();
        expect(consoleError).toHaveBeenCalledTimes(1);
        expect(consoleError.mock.calls[0]).toContain(err);

        group.mockRestore();
        consoleError.mockRestore();
    });

    it("treats null data the same as no data — not as a structured payload to group", () => {
        // `typeof null === "object"`, so this guards a real trap: a bare
        // `typeof data === "object"` check would try to group() a call that
        // passes `null` on purpose (several call sites do, e.g. stores/deps.ts).
        setRuntimeDebugLogs(true);
        const group = vi.spyOn(console, "groupCollapsed").mockImplementation(() => undefined);
        const spy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

        log("STORES deps: no translate function attached", null, "warn");

        expect(group).not.toHaveBeenCalled();
        expect(spy).toHaveBeenCalledTimes(1);

        group.mockRestore();
        spy.mockRestore();
    });
});

describe("DomainUtils: compareBookingsNewestFirst", () => {
    it("orders by date, newest first", () => {
        const rows = [
            {cID: 1, cBookDate: "2024-01-01"},
            {cID: 2, cBookDate: "2025-06-01"}
        ];
        expect(rows.sort(compareBookingsNewestFirst).map((r) => r.cID)).toEqual([2, 1]);
    });

    // initializeRecords used to sort by date alone, so same-day rows came out
    // in IndexedDB key order (oldest id first) and swapped places on reload.
    it("breaks same-day ties by cID, higher (newer) id first", () => {
        const rows = [
            {cID: 3, cBookDate: "2024-01-01"},
            {cID: 7, cBookDate: "2024-01-01"},
            {cID: 5, cBookDate: "2024-01-01"}
        ];
        expect(rows.sort(compareBookingsNewestFirst).map((r) => r.cID)).toEqual([7, 5, 3]);
    });
});
