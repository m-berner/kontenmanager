/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import type {Ref} from "vue";

import {VALIDATION_CODES} from "@/domain/constants";
import type {DomainValidationResult, ValidationCodeType, ValidationRuleType} from "@/domain/types";
import {sanitizeExternalUrl} from "@/domain/utils/url";
import {isPlausibleBookingDate} from "@/domain/utils/utils";
import * as ValidationRules from "@/domain/validation/rules";

/**
 * Helper to create a Vuetify-compatible validation rule.
 *
 * @param validator - Boolean function to check validity.
 * @param message - Error message if invalid.
 * @returns A validation rule function.
 */
export function createRule(
    validator: (_value: unknown) => boolean,
    message: string
): ValidationRuleType {
    return (value) => validator(value) || message;
}

/**
 * Removes all whitespace from a string.
 *
 * @param value - The value to clean.
 * @returns Cleaned string or null if input is not a string.
 */
export function cleanString(value: unknown): string | null {
    if (typeof value !== "string") return null;
    return value.replace(/\s/g, "");
}

/**
 * Normalizes a stock symbol the way `mapStockFormToDb` stores it: trimmed and uppercased, spaces
 * inside it ("BRK B") kept.
 *
 * @param value - The value to normalize.
 * @returns Normalized symbol, or null if input is not a string.
 */
export function normalizeSymbol(value: unknown): string | null {
    return typeof value === "string" ? value.trim().toUpperCase() : null;
}

/**
 * Rule that ensures only one of two fields can have a value greater than zero,
 * or that a single field is not negative. Used for Credit/Debit validation.
 *
 * @param zeroValue - The other value to check against.
 * @param message - Error message if invalid.
 * @returns A validation rule function.
 */
export function oneOfTwo(
    zeroValue: Ref<number> | number,
    message: string
): ValidationRuleType {
    return createRule((v) => {
        const tv = v as number;
        const zero = typeof zeroValue === "number" ? zeroValue : zeroValue.value;
        // Only one of the values could be 0
        if (tv > 0 && zero > 0) {
            return false;
        } else if (tv < 0) {
            return false;
        }
        return true;
    }, message);
}

/**
 * Rule that requires a value to be present (not null, undefined, or blank).
 *
 * A whitespace-only string counts as absent, since `mapStockFormToDb` trims the
 * company name this guards and would store `""`. Only strings are trimmed.
 *
 * @param message - Error message if invalid.
 * @returns A validation rule function.
 */
export function required(message: string): ValidationRuleType {
    return createRule(
        (v) => {
            if (v === null || v === undefined) return false;
            if (typeof v === "string") return v.trim() !== "";
            return true;
        },
        message
    );
}

// ========================================================================
// Basic Rules
// ========================================================================

/**
 * Rule that checks the length of a string as it will be stored: trimmed, with
 * inner whitespace runs collapsed to one space (`normalizeBookingTypeName`), so
 * the limit matches the field's `:counter`.
 *
 * @param min - Minimum length.
 * @param max - Maximum length.
 * @param message - Error message if invalid.
 * @returns A validation rule function.
 */
export function stringLength(
    min: number,
    max: number,
    message: string
): ValidationRuleType {
    return createRule((v) => {
        if (typeof v !== "string") return false;
        const stored = v.trim().replace(/\s+/g, " ");
        if (!stored) return false;
        return stored.length >= min && stored.length <= max;
    }, message);
}

export function regex(pattern: RegExp, message: string): ValidationRuleType {
    return createRule((v) => {
        const cleaned = cleanString(v);
        if (!cleaned) return false;
        return pattern.test(cleaned);
    }, message);
}

/**
 * Shared rules for a free-form name: required, 2–32 characters, and must start
 * with a letter or a digit in any script (`\p{L}`/`\p{N}`), so "2024 Gebühren"
 * passes and a leading punctuation mark does not. `cleanString` trims first, so
 * a leading space is judged by the first real character.
 */
export function nameRules(msgArray: readonly string[]): ValidationRuleType[] {
    return [
        required(msgArray[0]),
        stringLength(2, 32, msgArray[1]),
        regex(/^[\p{L}\p{N}]/u, msgArray[2])
    ];
}

/**
 * Rules for a stock's trading symbol: required, 1–32 characters, must start with
 * a letter or a digit, plus an optional duplicate check.
 *
 * Not `nameRules`: one-letter tickers (F, T, V) are real, and the provider
 * autofills this field. Digit starts (1COV, 2GB) are real too.
 *
 * The duplicate check mirrors the per-account unique index `stocks_uk4`, so a
 * clash shows on the field instead of as a ConstraintError on save. Compared in
 * the stored form (`normalizeSymbol`).
 *
 * @param msgArray - [required, length, mustBeginWithLetter, duplicate].
 * @param isDuplicate - Predicate resolving whether the symbol is already taken.
 * @returns A validation rule array.
 */
export function symbolRules(
    msgArray: readonly string[],
    isDuplicate?: (_symbol: string) => boolean
): ValidationRuleType[] {
    const rules: ValidationRuleType[] = [
        required(msgArray[0]),
        stringLength(1, 32, msgArray[1]),
        regex(/^[\p{L}\p{N}]/u, msgArray[2])
    ];

    if (isDuplicate) {
        rules.push(createRule((v) => {
            const symbol = normalizeSymbol(v);
            return !symbol || !isDuplicate(symbol);
        }, msgArray[3]));
    }

    return rules;
}

/**
 * Rule requiring a real booking type id. Unlike `required()`, this also
 * rejects `-1` — the sentinel id (`BOOKING_TYPES.NONE`) of the placeholder
 * "no type" entry the booking-type select always carries — since a booking
 * must resolve to a real type for `aggregateBookingsPerType`'s strict id
 * comparison to include it in any per-type/per-year sum.
 *
 * @param msgArray - Error message if invalid.
 * @returns A validation rule array.
 */
export function bookingTypeRules(msgArray: string[]): ValidationRuleType[] {
    return [createRule((v) => typeof v === "number" && v > 0, msgArray[0])];
}

/**
 * Rule requiring a real, positive stock id. Unlike `required()`, this also
 * rejects `0` — the sentinel id of the placeholder "no stock" row every
 * account's stocks store carries — since a stock-related booking (Buy/Sell/
 * Dividend) must resolve to an actual stock for portfolio/FIFO calculations
 * to include it.
 *
 * @param msgArray - Error message if invalid.
 * @returns A validation rule array.
 */
export function stockRules(msgArray: string[]): ValidationRuleType[] {
    return [createRule((v) => typeof v === "number" && v > 0, msgArray[0])];
}

export function amountRules(
    zeroValue: Ref<number> | number,
    msgArray: string[]
): ValidationRuleType[] {
    return [oneOfTwo(zeroValue, msgArray[0])];
}

/**
 * Rule for an amount field that must stay empty, because the amount belongs on
 * the other side.
 *
 * @param message - Error message if there is an amount.
 * @returns A validation rule array.
 */
export function noAmountRules(message: string): ValidationRuleType[] {
    return [createRule((v) => !(Number(v) > 0), message)];
}

/**
 * Rule requiring a share count greater than zero.
 *
 * Accepts a numeric *string* as well as a number: Vuetify's `v-text-field
 * type="number"` writes and validates the raw input string (`.number` is inert
 * on it). Parsed with `Number()`, not `toNumber()`, which falls back to 0 and
 * would let garbage through.
 *
 * @param msgArray - Error message if invalid.
 * @returns A validation rule array.
 */
export function countRules(msgArray: string[]): ValidationRuleType[] {
    return [createRule((v) => {
        if (typeof v === "number") return Number.isFinite(v) && v > 0;
        if (typeof v !== "string") return false;
        const trimmed = v.trim();
        // Number("") is 0, so the empty/cleared field must be rejected first.
        if (trimmed === "") return false;
        const parsed = Number(trimmed);
        return Number.isFinite(parsed) && parsed > 0;
    }, msgArray[0])];
}

export function validateIBAN(iban: string): boolean {
    return ValidationRules.validateIBAN(iban).isValid;
}

/**
 * Rules for a `type="date"` field bound to an ISO `YYYY-MM-DD` string.
 *
 * The second rule is the domain's `isPlausibleBookingDate`, the same check the
 * add and update usecases run. `new Date()` is not enough: it rolls
 * `2024-02-31` over to 2 March.
 */
export function isoDateRules(msgArray: string[]): ValidationRuleType[] {
    return [
        regex(/^\d{4}-\d{2}-\d{2}$/, msgArray[0]),
        createRule((v) => isPlausibleBookingDate(v as string), msgArray[1])
    ];
}

export function ibanRules(
    msgArray: readonly string[],
    isDuplicate?: (_iban: string) => boolean
): ValidationRuleType[] {
    const rules: ValidationRuleType[] = [
        required(msgArray[0]),
        fromDomain((v) => ValidationRules.validateIBAN(v as string), {
            [VALIDATION_CODES.INVALID_LENGTH]: msgArray[1],
            [VALIDATION_CODES.INVALID_FORMAT]: msgArray[2],
            // Same slot order as isinRules.
            [VALIDATION_CODES.INVALID_COUNTRY]: msgArray[3],
            [VALIDATION_CODES.INVALID_CHECKSUM]: msgArray[4],
            [VALIDATION_CODES.REQUIRED]: msgArray[0]
        }, msgArray[2])
    ];

    if (isDuplicate) {
        rules.push(createRule((v) => {
            const cleaned = cleanString(v);
            return !cleaned || !isDuplicate(cleaned.toUpperCase());
        }, msgArray[5]));
    }

    return rules;
}

export function validateISIN(isin: string): boolean {
    return ValidationRules.validateISIN(isin).isValid;
}

export function isinRules(
    msgArray: readonly string[],
    isDuplicate?: (_isin: string) => boolean
): ValidationRuleType[] {
    const rules: ValidationRuleType[] = [
        required(msgArray[0]),
        fromDomain((v) => ValidationRules.validateISIN(v as string), {
            [VALIDATION_CODES.INVALID_LENGTH]: msgArray[1],
            [VALIDATION_CODES.INVALID_FORMAT]: msgArray[2],
            [VALIDATION_CODES.INVALID_COUNTRY]: msgArray[3],
            [VALIDATION_CODES.INVALID_CHECKSUM]: msgArray[4],
            [VALIDATION_CODES.REQUIRED]: msgArray[0]
        }, msgArray[2])
    ];

    if (isDuplicate) {
        rules.push(createRule((v) => {
            const cleaned = cleanString(v);
            return !cleaned || !isDuplicate(cleaned.toUpperCase());
        }, msgArray[5]));
    }

    return rules;
}

/**
 * Rules for an account's BIC/SWIFT field.
 *
 * The map holds exactly the codes `validateSWIFT` can return; keep the two in
 * step, or a message is promised that the user is never shown.
 */
export function swiftRules(msgArray: readonly string[]): ValidationRuleType[] {
    return [
        required(msgArray[0]),
        fromDomain((v) => ValidationRules.validateSWIFT(v as string), {
            [VALIDATION_CODES.INVALID_LENGTH]: msgArray[1],
            [VALIDATION_CODES.INVALID_FORMAT]: msgArray[2],
            [VALIDATION_CODES.REQUIRED]: msgArray[0]
        }, msgArray[2])
    ];
}

/**
 * Rules for an optional external link (a stock's `cURL`).
 *
 * Rejects at entry what `sanitizeExternalUrl` rejects at the sink
 * (`javascript:`, `data:`, `file:` …), so the user sees it while typing.
 * Blank passes: the link is optional.
 *
 * @param message - Shown when the value is present but not a usable http(s) URL.
 */
export function urlRules(message: string): ValidationRuleType[] {
    return [
        createRule((v) => {
            const cleaned = cleanString(v);
            return !cleaned || sanitizeExternalUrl(cleaned) !== null;
        }, message)
    ];
}

/**
 * Wraps rules so a value equal to the record's STORED value passes unchecked.
 *
 * For the update path of fields whose stored value may legitimately fail the add-time rules: import
 * and the repositories accept a stock with no ISIN or symbol, and `cSwift` is stored without a format
 * check. Such a record must stay editable without inventing a value. Any *changed* value is still
 * checked in full. Compared after `normalize`, so a stored `undefined` (an omitted key) and a blank
 * field are the same value.
 *
 * Use on the update path only; the add path has no stored value.
 *
 * @param rules - The add-time rules.
 * @param getStored - The record's stored value (`undefined` = blank).
 * @param normalize - How the field is stored; removes all whitespace by default.
 */
export function acceptUnchanged(
    rules: ValidationRuleType[],
    getStored: () => string | undefined,
    normalize: (_value: unknown) => string | null = cleanString
): ValidationRuleType[] {
    const isUnchanged = (v: unknown): boolean =>
        (normalize(v) ?? "") === (normalize(getStored()) ?? "");
    return rules.map((rule) => (v: unknown) => isUnchanged(v) || rule(v));
}

/**
 * Map a domain DomainValidationResult to a Vuetify rule.
 *
 * A code with no entry in `messageMap` shows `fallback`, the field's own
 * translated format message, so an unmapped code never surfaces untranslated.
 */
function fromDomain(
    domainFn: (_v: string) => DomainValidationResult,
    messageMap: Partial<Record<ValidationCodeType, string>>,
    fallback: string
): ValidationRuleType {
    return (v: unknown) => {
        const normalized = cleanString(v) ?? "";
        const res = domainFn(normalized);
        if (res.isValid) return true;
        return (res.error && messageMap[res.error]) || fallback;
    };
}
