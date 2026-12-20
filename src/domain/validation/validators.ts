/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import type {BookingTypeRoleType} from "@/domain/constants";
import {BOOKING_TYPE_ROLE, CURRENCIES, ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS, serializeError} from "@/domain/errors";
import type {AccountRecord, BookingDb, BookingTypeDb, StockRecord} from "@/domain/types";
import {isoDate, isValidISODate, log, round2, toNumber} from "@/domain/utils/utils";
import {validateIBAN, validateISIN} from "@/domain/validation/rules";

function isValidRole(value: unknown): value is BookingTypeRoleType {
    return (
        value === BOOKING_TYPE_ROLE.BUY ||
        value === BOOKING_TYPE_ROLE.SELL ||
        value === BOOKING_TYPE_ROLE.DIVIDEND ||
        value === BOOKING_TYPE_ROLE.OTHER
    );
}

export function normalizeBookingTypeName(name: string): string {
    return name.trim().replace(/\s+/g, " ");
}

/**
 * Validates and normalizes account data and returns a structured account object.
 *
 * @param data - Raw account data to be validated and processed. Must be an object.
 * @returns The validated and normalized account data object.
 * @throws {@link AppError} If the input data is not an object or is null.
 */
export function validateAccount(data: unknown): AccountRecord {
    if (typeof data !== "object" || data === null) {
        throw appError(
            ERROR_DEFINITIONS.VALIDATION.B.CODE,
            ERROR_CATEGORY.VALIDATION,
            false
        );
    }
    const raw = data as Record<string, unknown>;

    const normalizedIban = normalizeString(raw.cIban);
    const ibanRes = validateIBAN(normalizedIban);
    if (!ibanRes.isValid) {
        log(
            "DOMAIN VALIDATION validators: Invalid IBAN",
            normalizedIban,
            "warn"
        );
    }

    return {
        cID: Number(raw.cID ?? 0),
        cSwift: normalizeString(raw.cSwift).toUpperCase(),
        cIban: normalizeString(raw.cIban).replace(/\s/g, "").toUpperCase(),
        cLogoUrl: normalizeString(raw.cLogoUrl),
        cWithDepot: Boolean(raw.cWithDepot),
        cCurrency: normalizeCurrency(raw.cCurrency)
    };
}

/**
 * Coerces a raw value into one of `CURRENCIES.SUPPORTED`, defaulting to EUR.
 *
 * An *unsupported* code is coerced rather than rejected for the reason
 * `CURRENCIES.SUPPORTED` documents: the divisor chain in `useOnlineStockData`
 * has a rate only for EUR and USD, so storing e.g. "CHF" would produce an
 * account whose quotes silently pass through unconverted. Coercing keeps the
 * stored value and the conversion capability in agreement.
 *
 * @param value - The raw `cCurrency` from a backup, a form, or an IndexedDB row.
 * @returns A supported ISO currency code.
 */
function normalizeCurrency(value: unknown): string {
    const code = normalizeString(value).toUpperCase();
    return (CURRENCIES.SUPPORTED as readonly string[]).includes(code)
        ? code
        : CURRENCIES.EUR;
}

/**
 * Validates and normalizes booking data to ensure it conforms to the expected structure
 * and data types. Throws an error if validation fails.
 *
 * @param data - The raw input data to be validated and normalized.
 * @returns The validated and normalized booking data in the `BookingDb` format.
 * @throws {@link AppError} If the input data is not structured as expected or validation fails.
 */
export function validateBooking(data: unknown): BookingDb {
    if (typeof data !== "object" || data === null) {
        throw appError(
            ERROR_DEFINITIONS.VALIDATION.A.CODE,
            ERROR_CATEGORY.VALIDATION,
            false
        );
    }

    const raw = data as Record<string, unknown>;

    // Basic normalization
    const normalized: BookingDb = {
        cID: Number(raw.cID ?? 0),
        cBookDate: normalizeDate(raw.cBookDate),
        cExDate: normalizeDate(raw.cExDate),
        // Rounded to 2 decimals here, not inside normalizeAmount: that helper
        // also normalizes cCount below, which is a share count, not a
        // currency amount, and must keep whatever precision it's given
        // (fractional fund shares). Rounding only the money fields closes the
        // import path for an unrounded amount (e.g. a hand-edited backup)
        // the same way CurrencyInput.vue's parseCurrency
        // now closes the form-entry path — this is the single point both
        // paths funnel through before a booking reaches the DB or the store.
        cDebit: round2(normalizeAmount(raw.cDebit)),
        cCredit: round2(normalizeAmount(raw.cCredit)),
        cDescription: normalizeString(raw.cDescription),
        cCount: normalizeAmount(raw.cCount),
        cBookingTypeID: Number(raw.cBookingTypeID ?? 0),
        cAccountNumberID: Number(raw.cAccountNumberID ?? 0),
        cStockID: Number(raw.cStockID ?? 0),
        // Signed (schema 30): a negative value is the credit/refund side.
        cSoli: round2(normalizeAmount(raw.cSoli)),
        cTax: round2(normalizeAmount(raw.cTax)),
        cFee: round2(normalizeAmount(raw.cFee)),
        cSourceTax: round2(normalizeAmount(raw.cSourceTax)),
        cTransactionTax: round2(normalizeAmount(raw.cTransactionTax)),
        cMarketPlace: normalizeString(raw.cMarketPlace)
    };

    // Domain rules
    if (normalized.cAccountNumberID === 0) {
        log(
            "DOMAIN VALIDATION validators: Booking missing account ID",
            normalized,
            "warn"
        );
    }

    return normalized;
}

/**
 * Validates and transforms the provided input data into a BookingTypeDb object.
 *
 * @param data - The input data to validate and transform. It is expected to be an object that conforms to the structure required by BookingTypeDb.
 * @returns Returns a transformed BookingTypeDb object if the input is valid. Throws an error if the input is invalid.
 */
export function validateBookingType(data: unknown): BookingTypeDb {
    if (typeof data !== "object" || data === null) {
        throw appError(
            ERROR_DEFINITIONS.VALIDATION.D.CODE,
            ERROR_CATEGORY.VALIDATION,
            false
        );
    }
    const raw = data as Record<string, unknown>;
    const cID = Number(raw.cID ?? 0);
    const cName = normalizeBookingTypeName(normalizeString(raw.cName));
    return {
        cID,
        cName,
        cAccountNumberID: Number(raw.cAccountNumberID ?? 0),
        // Every caller hands over a valid role: forms always set one, and every
        // imported backup comes from this app's export, which refuses a booking
        // type without one (`validateDataIntegrity` in `verifyExportIntegrity`).
        // "other" is the role with no special meaning, for anything else.
        cRole: isValidRole(raw.cRole) ? raw.cRole : BOOKING_TYPE_ROLE.OTHER
    };
}

/**
 * Validates and normalizes stock data.
 *
 * @param data - The raw stock data to validate and normalize.
 * @returns The normalized and validated stock data in the expected format.
 * @throws {@link AppError} If the input data is not an object or validation fails.
 */
export function validateStock(data: unknown): StockRecord {
    if (typeof data !== "object" || data === null) {
        throw appError(
            ERROR_DEFINITIONS.VALIDATION.C.CODE,
            ERROR_CATEGORY.VALIDATION,
            false
        );
    }
    const raw = data as Record<string, unknown>;

    const normalizedIsin = normalizeString(raw.cISIN);
    const isinRes = validateISIN(normalizedIsin);
    if (!isinRes.isValid) {
        log(
            "DOMAIN VALIDATION validators: Invalid ISIN",
            normalizedIsin,
            "warn"
        );
    }

    return {
        cID: Number(raw.cID ?? 0),
        cCompany: normalizeString(raw.cCompany),
        cISIN: normalizeString(raw.cISIN).replace(/\s/g, "").toUpperCase(),
        cSymbol: normalizeString(raw.cSymbol).toUpperCase(),
        cFirstPage: Number(raw.cFirstPage ?? 0),
        cFadeOut: Number(raw.cFadeOut ?? 0),
        cMeetingDay: normalizeString(raw.cMeetingDay),
        cQuarterDay: normalizeString(raw.cQuarterDay),
        cURL: normalizeString(raw.cURL),
        cAccountNumberID: Number(raw.cAccountNumberID ?? 0),
        cAskDates: normalizeString(raw.cAskDates)
    };
}

/**
 * Converts the given input into a normalized numeric value.
 * If the input is not a finite number, defaults to 0.
 *
 * @param value - The input to be normalized, which can be of any type.
 * @returns The normalized numeric value or 0 if the input is not finite.
 */
function normalizeAmount(value: unknown): number {
    const num = toNumber(value as string | number);
    return Number.isFinite(num) ? num : 0;
}

/**
 * Normalizes the provided value into an ISO 8601 date string. Accepts valid ISO date strings
 * or UNIX timestamp values and returns them in ISO 8601 format. Logs warnings for invalid input.
 *
 * @param value - The input value to normalize, which can be a string or a number.
 *                          Strings are evaluated to check if they are valid ISO date strings,
 *                          and numbers are treated as UNIX timestamps.
 * @returns Returns the normalized ISO 8601 date string if the input is valid.
 *                  Returns an empty string for invalid or unsupported values.
 */
function normalizeDate(value: unknown): string {
    if (typeof value === "string" && isValidISODate(value)) {
        return value;
    }
    if (typeof value === "number") {
        try {
            return isoDate(value);
        } catch (err) {
            log(
                "DOMAINS VALIDATION validators: Invalid numeric date value",
                {value, error: serializeError(err)},
                "warn"
            );
        }
    }

    if (value !== undefined && value !== null && value !== "") {
        log(
            "DOMAINS VALIDATION validators: Invalid date value",
            value,
            "warn"
        );
    }

    // Explicit invalid-date fallback to avoid silently mutating data "today".
    return "";
}

/**
 * Normalizes the provided value by ensuring it is a string and trimming any leading or trailing whitespace.
 *
 * @param value - The value to be normalized.
 * @returns Returns the normalized string. If the input is not a string, an empty string is returned.
 */
function normalizeString(value: unknown): string {
    if (typeof value !== "string") return "";
    return value.trim();
}

