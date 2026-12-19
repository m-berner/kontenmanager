/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import type {LogLevelType, NumberParseOptions} from "@/domain/types";

/**
 * Detects whether a number-like string is in German (de) or English (en) format.
 *
 * Heuristics:
 * - Exactly one dot, no comma -> assume US/EN decimal.
 * - Multiple dots, no comma -> assume DE thousands-grouping (e.g. "1.234.567").
 * - Exactly one comma, no dot -> DE decimal, wherever the comma sits.
 * - Multiple commas, no dot -> EN thousands-grouping.
 * - Both present -> if the last comma is after the last dot, prefer DE; else EN.
 *
 * @param str - Input string containing a number representation.
 * @returns The detected locale code: `"de"` or `"en"`.
 */
export function detectNumberFormat(str: string): "de" | "en" {
    const dotCount = (str.match(/\./g) || []).length;
    const commaCount = (str.match(/,/g) || []).length;
    const lastDot = str.lastIndexOf(".");
    const lastComma = str.lastIndexOf(",");

    // Exactly one dot, no comma: US decimal format.
    if (commaCount === 0 && dotCount === 1) {
        return "en";
    }

    // Multiple dots, no comma: German thousands-grouping (e.g. "1.234.567"),
    // since a valid number never contains more than one decimal point.
    if (commaCount === 0 && dotCount > 1) {
        return "de";
    }

    // Multiple commas, no dot: US thousands-grouping (e.g. "1,234,567"),
    // since a valid number never contains more than one decimal separator.
    if (dotCount === 0 && commaCount > 1) {
        return "en";
    }

    // Exactly one comma: always a German decimal. This used to answer "en"
    // when more than 3 digits followed the comma, but English grouping puts
    // EXACTLY 3 digits after every comma, so "1,3105" or "0,12345" can only be
    // a decimal fraction — read as grouping they became 13105 and 12345. (With
    // exactly 3 digits, "1,234", it already answered "de"; that is unchanged.)
    // Tradegate's 4-decimal penny-stock quotes hit this in production, which
    // is why `tgate.ts` still pins "de" explicitly.
    if (dotCount === 0 && commaCount === 1) {
        return "de";
    }

    // Both present: comma after dot = European
    return lastComma > lastDot ? "de" : "en";
}

/**
 * The local calendar day of `date` as YYYY-MM-DD.
 *
 * Unlike `isoDate`/`toISOString()`, which give the UTC day, this is the day on
 * the user's own clock — what a file "written today" should be stamped with.
 * `toISOString()` stamped an export made at 00:30 CET with the previous day.
 *
 * @param date - The point in time (defaults to now).
 * @returns The local date string.
 */
export function localIsoDate(date: Date = new Date()): string {
    const pad = (value: number): string => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Converts a timestamp in milliseconds to an ISO date string (YYYY-MM-DD).
 *
 * @param ms - The timestamp in milliseconds.
 * @returns The formatted ISO date string.
 * @throws {@link AppError} If the timestamp is invalid.
 */
export function isoDate(ms: number): string {
    const MAX_MS = 8.64e15;
    if (!Number.isFinite(ms) || Math.abs(ms) > MAX_MS) {
        throw appError(
            ERROR_DEFINITIONS.UTILS.B.CODE,
            ERROR_CATEGORY.VALIDATION,
            false
        );
    }
    return new Date(ms).toISOString().substring(0, 10);
}

/**
 * Checks if a string is a valid ISO date (YYYY-MM-DD).
 *
 * @param iso - The string to validate.
 * @returns True if valid, false otherwise.
 */
export function isValidISODate(iso: string): boolean {
    return parseISODateParts(iso) !== null;
}

/**
 * CSS color assigned to each layer tag a `log()` message starts with (e.g.
 * `"STORES settings: init"` -> tag `"STORES"`). Purely cosmetic: lets a busy
 * browser console be scanned by layer instead of reading every line's
 * leading word. An unrecognized tag (or a message with no tag at all) falls
 * back to the console's default color — see `styleTag`.
 */
const LOG_TAG_COLORS: Readonly<Record<string, string>> = {
    ENTRYPOINTS: "#8e44ad",
    SERVICES: "#2980b9",
    USECASES: "#16a085",
    DOMAINS: "#7f8c8d",
    COMPONENTS: "#d35400",
    STORES: "#27ae60",
    PLUGINS: "#c0392b",
    COMPOSABLES: "#34495e",
    DATABASE: "#f39c12",
    VIEWS: "#1a5276"
};

/**
 * Runtime override for `log()`'s production gate.
 *
 * Separate from the compile-time `VITE_DEBUG_LOGS` env var: that one requires
 * a dedicated rebuild, which is impractical for diagnosing an
 * already-installed extension. This flag can be flipped without a rebuild —
 * see `setRuntimeDebugLogs`.
 */
let runtimeDebugLogs = false;

/**
 * Enables or disables `log()`'s runtime debug override.
 *
 * Wired from `stores/settings.ts`, itself synced with the persisted
 * `BROWSER_STORAGE.DEBUG_LOGS` setting (toggled on the options page's
 * "Diagnostics" tab) — so this call happens once per context at startup and
 * again whenever the setting changes, not once per `log()` call.
 *
 * @param enabled - Whether debug logs should be emitted regardless of build mode.
 */
export function setRuntimeDebugLogs(enabled: boolean): void {
    runtimeDebugLogs = enabled;
}

/**
 * Splits a `log()` message into its leading layer tag and the rest, and
 * builds the `%c`-styled console arguments for it.
 *
 * Falls back to the plain message (no `%c` tokens, no style args) when the
 * leading word isn't a recognized tag, so unusual call sites still print
 * normally instead of showing a literal `%c`.
 *
 * @param msg - The raw `log()` message.
 */
function styleTag(msg: string): { text: string; styles: string[] } {
    const spaceIdx = msg.indexOf(" ");
    const tag = spaceIdx === -1 ? msg : msg.slice(0, spaceIdx);
    const color = LOG_TAG_COLORS[tag];
    if (!color) return {text: msg, styles: []};

    const rest = spaceIdx === -1 ? "" : msg.slice(spaceIdx);
    return {
        text: `%c${tag}%c${rest}`,
        styles: [`color:${color};font-weight:600`, "color:inherit;font-weight:400"]
    };
}

/**
 * Logs a message to the console, optionally including additional data and specifying a log level.
 *
 * A structured payload (an object or array, but not an `Error`) is printed
 * inside a collapsed `console.group` instead of appended inline — an array of
 * records renders as a `console.table` — so a console full of these calls
 * stays scannable: the colored summary line is always visible, the payload
 * is one click away instead of pushing everything below it off-screen. An
 * `Error` is deliberately excluded and stays inline, since seeing it
 * immediately matters more than keeping the console compact.
 *
 * @param msg - The message to be logged.
 * @param data - Optional additional data to log alongside the message.
 * @param level - Optional log level to determine the console method (e.g., "log", "warn", "error").
 */
export function log(msg: string, data?: unknown, level?: LogLevelType): void {
    // Default: silent outside development to keep production bundles clean.
    // Override via `.env.*` (`VITE_DEBUG_LOGS=true`, requires a rebuild) or at
    // runtime via `setRuntimeDebugLogs` (the options page's debug-logging toggle).
    const debugLogs =
        import.meta.env.MODE === "development" ||
        import.meta.env.VITE_DEBUG_LOGS === "true" ||
        runtimeDebugLogs;
    if (!debugLogs) return;

    /* eslint-disable no-console */
    const methods: Record<LogLevelType, (..._args: unknown[]) => void> = {
        log: console.log.bind(console),
        info: console.info.bind(console),
        warn: console.warn.bind(console),
        error: console.error.bind(console)
    };
    const group = console.groupCollapsed.bind(console);
    const groupEnd = console.groupEnd.bind(console);
    const table = console.table.bind(console);
    /* eslint-enable no-console */

    const logFn = level ? methods[level] : methods.log;
    const {text, styles} = styleTag(msg);

    const isStructuredPayload =
        data !== undefined && data !== null && typeof data === "object" && !(data instanceof Error);
    if (!isStructuredPayload) {
        data !== undefined ? logFn(text, ...styles, data) : logFn(text, ...styles);
        return;
    }

    group(text, ...styles);
    if (Array.isArray(data) && data.length > 0 && typeof data[0] === "object" && data[0] !== null) {
        table(data);
    } else {
        logFn(data);
    }
    groupEnd();
}

/**
 * Normalizes a localized numeric string into a canonical form parseable by `parseFloat`.
 *
 * - For `de`, removes a thousand separators `.` and replaces decimal comma with dot.
 * - For `en`, removes a thousand separators `,` and keeps dot as decimal.
 *
 * @param str - Localized numeric string.
 * @param locale - Locale: `"de"` or `"en"`.
 * @returns A normalized number string suitable for `Number.parseFloat`.
 */
export function normalizeNumber(str: string, locale: "de" | "en"): string {
    return locale === "de"
        ? str.replace(/\./g, "").replace(",", ".")
        : str.replace(/,/g, "");
}

/**
 * Rounds a given number to two decimal places.
 *
 * The scaled value is nudged by a *relative* epsilon before rounding to undo
 * binary-representation error: `1.005 * 100` is `100.49999999999999`, not
 * `100.5`, so a plain `Math.round` returned `1` instead of `1.01`. Every
 * aggregate in `domain/logic.ts` funnels through here, so that was a systematic
 * downward bias on exact half-cents.
 *
 * The nudge is deliberately always positive rather than sign-symmetric: that
 * preserves JavaScript's round-half-toward-+Infinity semantics for negative
 * values, so this fixes the representation error without silently changing how
 * negative totals round.
 *
 * @param value - The number to be rounded.
 * @returns The number rounded to two decimal places.
 */
export function round2(value: number): number {
    if (!Number.isFinite(value)) return value;
    const scaled = value * 100;
    return Math.round(scaled + Number.EPSILON * Math.abs(scaled)) / 100;
}

/**
 * Converts a string, number, or boolean to a number.
 * Handles various of number formats including
 * - European format: 1.234,56 (dot as a thousand separator, comma as decimal)
 * - US format: 1,234.56 (comma as a thousand separator, dot as decimal)
 * - Percentages: 25% -> 25
 * - Whitespace and tabs
 *
 * @param value - Input value to convert.
 * @param options - Optional configuration for locale, fallback, and error behavior.
 * @returns Parsed number or fallback value.
 */
export function toNumber(
    value: string | boolean | number | undefined | null,
    options: NumberParseOptions = {}
): number {
    const {locale, fallback = 0, throwOnError = false} = options;

    // Handle primitive types
    if (value === null || value === undefined) return fallback;
    if (typeof value === "boolean") return value ? 1 : 0;
    if (typeof value === "number") {
        return Number.isNaN(value) ? fallback : value;
    }

    // Clean and parse string
    const cleaned = value
        .toString()
        .trim()
        .replace(/[\s\t]/g, "")
        .replace(/%$/g, "");

    if (cleaned === "") return fallback;

    const isParseError = () => {
        if (throwOnError) {
            throw appError(
                ERROR_DEFINITIONS.UTILS.C.CODE,
                ERROR_CATEGORY.VALIDATION,
                false
            );
        }
    };

    try {
        // Auto-detect format if locale not specified
        const detectedLocale = locale || detectNumberFormat(cleaned);
        const normalized = normalizeNumber(cleaned, detectedLocale);
        const result = Number.parseFloat(normalized);

        if (Number.isNaN(result)) {
            isParseError();
            return fallback;
        }

        return result;
    } catch (error) {
        if (throwOnError) throw error;
        return fallback;
    }
}

/**
 * Creates a Date object from an ISO date string (YYYY-MM-DD) set to midnight UTC.
 *
 * @param iso - The ISO date string.
 * @returns A Date object representing the start of the day.
 * @throws {@link AppError} If the date format is invalid.
 */
export function utcDate(iso: string): Date {
    if (iso === "") return new Date(NaN);

    const parts = parseISODateParts(iso);
    if (parts === null) {
        throw appError(
            ERROR_DEFINITIONS.UTILS.A.CODE,
            ERROR_CATEGORY.VALIDATION,
            false
        );
    }
    return utcFromParts(parts.year, parts.month, parts.day);
}

/**
 * Builds a UTC midnight Date from explicit y/m/d without `Date.UTC`'s
 * two-digit-year remapping.
 *
 * `Date.UTC(year, …)` coerces any year in 0–99 to `1900 + year` (ECMA-262).
 * `DATE.ISO_DATE_REGEX` accepts a four-digit year, so `"0050-01-01"` used to
 * come back as 1950 and `"0004-02-29"` was validated against 1904's calendar
 * rather than year 4's. Unreachable through the `type="date"` pickers, but
 * reachable through a hand-edited backup — `validateBooking`'s `normalizeDate`
 * would then accept and store the misread value.
 *
 * `setUTCFullYear` performs no such remapping.
 *
 * @param year - Full year (not abbreviated).
 * @param month - 1-based month.
 * @param day - Day of month.
 * @returns A Date at UTC midnight on the given day.
 */
function utcFromParts(year: number, month: number, day: number): Date {
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(0, 0, 0, 0);
    return date;
}

/**
 * Sort key for an ISO date string, mapping anything that is not a strict
 * `YYYY-MM-DD` date to `-Infinity` so it orders as "oldest" instead of
 * poisoning comparisons.
 *
 * Strict on purpose, not `new Date(str)`: the engine also parses
 * `"2024-6-1"`, `"2024/06/01"` or `"June 1, 2024"` (as local midnight), while
 * `isValidISODate`, `getBookingYear` and validateBooking's `normalizeDate`
 * treat those as undated. A legacy row with such a date then sorted at its
 * real date in FIFO but as undated after a backup round trip, so the export's
 * oversell check (raw rows) passed while the import's (normalized rows)
 * refused the app's own backup.
 */
function isoSortKey(isoDate: string): number {
    // An arithmetic key from one allocation-free parse: only the order
    // matters, and YYYYMMDD orders exactly like the date. Validating with
    // isValidISODate and then parsing again with utcDate made every comparison
    // ~10x slower, which the full-store sort in initializeRecords (boot,
    // account switch, import) and the per-stock sorts behind portfolio.active
    // pay on every call.
    const key = isoDateKey(isoDate);
    return key < 0 ? Number.NEGATIVE_INFINITY : key;
}

/**
 * Compares two ISO date strings, newest first, tolerating unparseable values.
 *
 * Must be used instead of the obvious
 * `new Date(b).getTime() - new Date(a).getTime()`, which is `NaN` for a blank
 * date (validateBooking's normalizeDate deliberately yields "" for a missing or
 * malformed date, which a backup import can carry in), and a comparator that
 * returns `NaN` does not merely misplace that one element. It makes the sort
 * result **arbitrary for the entire array**, because the engine's merge
 * decisions become undefined. Verified: three BUY lots with one blank date
 * produced a FIFO cost basis of 100 or 999 from the same input depending only on
 * the starting permutation, with the two VALID lots also coming out in the wrong
 * relative order.
 *
 * Subtraction is avoided entirely rather than just clamping the key, because
 * `-Infinity - -Infinity` is itself `NaN` — two dateless rows would have
 * reintroduced the same bug. Explicit comparison keeps every result finite.
 *
 * @param a - First ISO date string.
 * @param b - Second ISO date string.
 * @returns Negative if `a` is newer, positive if `b` is newer, 0 if equal.
 */
export function compareIsoDateDesc(a: string, b: string): number {
    const keyA = isoSortKey(a);
    const keyB = isoSortKey(b);
    if (keyA === keyB) return 0;
    return keyB > keyA ? 1 : -1;
}

/**
 * Newest-first order for bookings: by booking date, then by `cID` (the higher
 * id is the later entry) so same-day bookings have one fixed order.
 *
 * The single definition of the bookings list order. `initializeRecords` used
 * to sort by date alone while `calculateInvestByStockId` added the `cID`
 * tie-break, so same-day rows came out in IndexedDB key order on load
 * (oldest id first) but newest-first for rows added in the session, and
 * swapped places on every reload.
 */
export function compareBookingsNewestFirst(
    a: { cBookDate: string; cID: number },
    b: { cBookDate: string; cID: number }
): number {
    return compareIsoDateDesc(a.cBookDate, b.cBookDate) || b.cID - a.cID;
}

/**
 * Computed function that returns CSS classes for profit/loss display.
 * Applies red color for negative values; positive/zero values are left to
 * inherit the active theme's foreground color.
 *
 * The non-negative branch deliberately sets NO color. It used to return
 * `color-black`, a literal `color: black` — but the `dark` theme is fully
 * user-selectable (ThemeSelector renders a radio for every configured theme) and
 * paints surfaces `#23222B`, so every gain became black-on-near-black at roughly
 * 1.2:1 contrast: invisible. Losses stayed red and legible, so a dark-theme user
 * could read only their losses. Inheriting lets Vuetify's on-surface color do the
 * right thing in every theme.
 *
 * This is a domain helper with no say in where its classes land, so staying
 * theme-neutral was the right call independently of any stylesheet — and it has
 * since been vindicated. The neighboring mValue cell *did* rely on style.css
 * hardcoding a light row background in every theme, which let it use
 * `color-black`; when that hardcoding was replaced by a translucent overlay so
 * the tables follow the theme, that cell's color had to be removed too. This
 * helper needed no change.
 *
 * @param value - Value to determine CSS class for.
 */
export function winLossClass(value: number): string {
    return value < 0
        ? "color-red font-weight-bold"
        : "font-weight-bold";
}

/**
 * A strict `YYYY-MM-DD` date (the shape of `DATE.ISO_DATE_REGEX`, plus a real
 * month and a day that exists in it) as the number `YYYYMMDD`, or `-1`.
 *
 * Read character by character, with no regex, split or Date: it runs for both
 * operands of every comparison in a date sort (see `isoSortKey`). The month
 * length is computed rather than taken from a Date, which would also remap
 * two-digit years (see `utcFromParts`).
 *
 * @param iso - The string to check.
 * @returns `YYYYMMDD`, or `-1` if `iso` is not a valid ISO date.
 */
function isoDateKey(iso: string): number {
    if (typeof iso !== "string" || iso.length !== 10 || iso.charCodeAt(4) !== 45 || iso.charCodeAt(7) !== 45) {
        return -1;
    }
    const digit = (i: number): number => {
        const code = iso.charCodeAt(i) - 48;
        return code >= 0 && code <= 9 ? code : NaN;
    };
    const year = digit(0) * 1000 + digit(1) * 100 + digit(2) * 10 + digit(3);
    const month = digit(5) * 10 + digit(6);
    const day = digit(8) * 10 + digit(9);
    // A non-digit makes its field NaN, which every range check below rejects;
    // the year has no range check, so it is tested explicitly.
    if (Number.isNaN(year) || !(month >= 1 && month <= 12)) {
        return -1;
    }
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const daysInMonth = month === 2
        ? (isLeap ? 29 : 28)
        : (month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31);
    if (!(day >= 1 && day <= daysInMonth)) {
        return -1;
    }
    return year * 10000 + month * 100 + day;
}

/**
 * Parses an ISO-formatted date string and extracts its year, month, and day components.
 *
 * @param iso - A string in the ISO date format (YYYY-MM-DD).
 * @returns An object containing `year`, `month`, and `day` as numeric values if the input is valid; otherwise, `null`.
 */
function parseISODateParts(
    iso: string
): { year: number; month: number; day: number } | null {
    const key = isoDateKey(iso);
    if (key < 0) {
        return null;
    }
    return {year: Math.floor(key / 10000), month: Math.floor(key / 100) % 100, day: key % 100};
}