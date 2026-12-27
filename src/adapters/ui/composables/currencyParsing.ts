/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Pure locale-aware number parsing behind `CurrencyInput.vue`'s text field.
 *
 * Extracted from the SFC so it can be tested: a `<script setup>` block is not importable.
 */

import {round2} from "@/domain/utils/utils";

/**
 * Detects the given locale's group (thousands) and decimal separator
 * characters, so a fully formatted display value (e.g. "$1,234.56" or
 * "1.234,56 €") can be reversed back into a plain number correctly, instead
 * of assuming "," is always the decimal separator.
 */
export function getSeparators(locale: string): { group: string; decimal: string } {
    const parts = new Intl.NumberFormat(locale).formatToParts(1234.5);
    return {
        group: parts.find((p) => p.type === "group")?.value ?? ",",
        decimal: parts.find((p) => p.type === "decimal")?.value ?? "."
    };
}

/**
 * Whether `text` uses the locale's group separator as its decimal separator, as in "12,50" or
 * "1.234,50" typed with an English UI. True only where it cannot be grouping: it comes after the
 * locale's decimal separator, or it is the only separator and has 1-2 digits after it or no digit
 * before it. "12,345" stays ambiguous and is read by the locale.
 */
function usesOtherSeparators(text: string, group: string, decimal: string): boolean {
    const lastGroup = text.lastIndexOf(group);
    if (lastGroup === -1) return false;
    const lastDecimal = text.lastIndexOf(decimal);
    if (lastDecimal !== -1) return lastGroup > lastDecimal;
    if (text.indexOf(group) !== lastGroup) return false;

    const before = text.slice(0, lastGroup);
    const after = text.slice(lastGroup + group.length);
    // Not after a letter: the dot of an abbreviated currency ("kr.500") is no separator.
    return /\d$/.test(before) ? /^\d{1,2}(?!\d)/.test(after) : /^\d/.test(after) && !/\p{L}$/u.test(before);
}

/**
 * Parses a currency text-field value into a number, rounded to 2 decimals.
 *
 * A dot followed by at most 2 digits can only be a real decimal fraction, so
 * it's safe to parse directly regardless of locale. This covers the raw
 * dot-decimal editing state `CurrencyInput`'s `onFocus`/`onInput` seed (always
 * 2-decimal — see `onFocus`). A dot followed by 3+ digits is genuinely
 * ambiguous in a locale where "." is the group separator (e.g. de-DE "1.234"
 * typed/pasted as a whole-number amount, not a fraction) and must fall
 * through to the locale-aware branch below, which strips it as a group
 * separator instead of misreading it as "1.234".
 *
 * The sign is read separately from the magnitude (see the body): in a
 * symbol-prefix locale the minus and the first digit are not adjacent, so it
 * cannot be folded into the digit match.
 *
 * Both branches round to 2 decimals, so an amount with 3+ fraction digits
 * (a typo, an unrounded import) cannot round-trip through focus/blur into the
 * group-separator branch and become 12345 from 12.345.
 *
 * @param value - The raw text field value.
 * @param locale - The active `vue-i18n` locale, used to resolve separators.
 * @returns The parsed amount, rounded to 2 decimals, or 0 if unparseable.
 */
export function parseCurrency(value: string, locale: string): number {
    if (!value) return 0;
    const trimmed = value.trim();

    if (/^-?\d+(\.\d{1,2})?$/.test(trimmed)) {
        return round2(Number.parseFloat(trimmed));
    }

    const compact = trimmed.replace(/\s/g, "");
    let {group, decimal} = getSeparators(locale);
    if (usesOtherSeparators(compact, group, decimal)) [group, decimal] = [decimal, group];
    // Strip group (thousands) separators first, then normalize the decimal
    // separator to ".", so locale-formatted display values like "$1,234.56"
    // or "1.234,56 €" both parse to 1234.56.
    const withoutGroups = compact.split(group).join("");
    const normalized = decimal === "." ? withoutGroups : withoutGroups.split(decimal).join(".");
    // Magnitude and sign are matched SEPARATELY, not as one `-?\d+…` pattern. In a locale that
    // prefixes the currency symbol the minus and the first digit are not adjacent ("-$1,234.56" on
    // en-US), so a single pattern would start at the digits and return a POSITIVE number.
    //
    // That reaches past display: `CurrencyInput`'s `wrappedRules` runs this on the FORMATTED string at
    // submit time, so `oneOfTwo`'s `v < 0` rejection (validationAdapter.ts) depends on it.
    //
    // U+2212 MINUS SIGN is accepted alongside ASCII "-", because some locales' Intl output uses it.
    //
    // The second alternative is an amount without a leading zero (",50"), which must not become 50.
    const match = normalized.match(/\d+(\.\d*)?|(?<!\p{L})\.\d+/u);
    if (!match) return 0;
    const isNegative = /[-−]/.test(normalized.slice(0, match.index));
    const magnitude = Number.parseFloat(match[0]);
    return round2(isNegative ? -magnitude : magnitude);
}
