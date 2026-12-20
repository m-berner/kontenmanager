/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Search configuration for `HomeContent`'s bookings table.
 *
 * Extracted from the SFC so it can be tested: its correctness depends on
 * Vuetify's filter internals. In `bookingSearch.test.ts`, the
 * `"VDataTable's real internal item shape"` block is the one that matters:
 * the other tests feed plain row objects, which is not what `VDataTable`
 * hands a `customKeyFilter` (see `createBookingSearchFilter`).
 *
 * Not a `use*` composable — it holds no reactive state and calls no Vue API. It
 * lives here rather than in `views/` because that folder is for `.vue` screens;
 * this is the plain-module neighbor its single consumer imports.
 */

/**
 * The booking fields the search box may match.
 *
 * Without an explicit list, Vuetify's `useFilter` falls back to
 * `Object.keys(item)` and filters across **every property of the raw booking**,
 * so typing `5` matched any booking whose `cID`, `cStockID`,
 * `cAccountNumberID`, `cSoli`, `cTransactionTax`, … contained a 5 —
 * fields not rendered anywhere in the table.
 *
 * `cBookDate` is matched both as the raw ISO string (so a bare year like
 * "2024" still matches even though the cell shows a locale-formatted short
 * date that may not contain it verbatim — de-DE's short format uses a
 * 2-digit year) and, via `createBookingSearchFilter`'s `formatDate`, as the
 * formatted text the cell actually renders.
 *
 * Not `as const`: Vuetify's `filterKeys` prop is typed `string[]`, and a
 * readonly tuple is not assignable to it.
 */
export const BOOKING_SEARCH_KEYS: string[] = [
    "cBookDate",
    "cDebit",
    "cCredit",
    "cDescription",
    "cBookingTypeID",
    "cStockID"
];

/**
 * Builds the `custom-key-filter` entries for the columns whose rendered text
 * differs from the raw field Vuetify's default filter would otherwise match:
 *
 * - `cBookingTypeID`: the row carries only the numeric id; the Buchungstyp column
 *   renders `records.bookingTypes.getNameById(...)`, resolved at render time.
 *   So searching for "Dividende" matched nothing even though the word was on
 *   screen.
 * - `cStockID`: likewise only a numeric id; the Company column renders the
 *   stock's `cCompany`, resolved at render time (blank for a non-stock
 *   booking). Matching the raw id would hit numbers shown nowhere.
 * - `cDebit`/`cCredit`: the cells render `n(value, "currency")` (locale
 *   grouping/decimal separators and the currency symbol), while the default
 *   filter matches `String(value)` — the raw dot-decimal number. A de-DE user
 *   sees "12,50 €" but typing "12,50" found nothing, while "12.5" (never
 *   shown anywhere) matched.
 * - `cBookDate`: the cell renders a locale-formatted short date
 *   (`d(utcDate(value), "short")`) for a valid date and nothing for an
 *   invalid/blank one, while the default filter matches the raw ISO string
 *   verbatim — so typing the displayed date (e.g. "15.03.24") found nothing.
 *   Matched against BOTH the formatted text and the raw ISO string, not just
 *   the formatted one: a bare year ("2024") is still useful and may not
 *   appear in the formatted short date at all (de-DE's short format uses a
 *   2-digit year).
 *
 * All five keys share the exact same function, checking all five fields on
 * every call regardless of which key triggered it — not five independent
 * per-key checks. That is deliberate, not simpler-but-equivalent: Vuetify's
 * `filterMode="union"` does NOT independently OR every registered
 * `customKeyFilter` entry against the row. Its actual rule (`filter.js`):
 * keep the row if EITHER every custom filter matched, OR some *other*,
 * default-filtered key matched. With a single custom filter (the original
 * `cBookingTypeID`-only shape) those two things coincided, so it read as plain
 * OR-across-everything. Registering separate, independent filters for the
 * other keys breaks that: a type-name-only search would then have to satisfy
 * every registered filter at once to count as "all custom filters matched",
 * so a row matching only by type name would be dropped. Using one shared
 * "does anything match?" function for every custom key makes them agree
 * unanimously whenever any one of the fields actually matches, restoring the
 * OR semantics the single-filter case had by accident.
 *
 * Vuetify passes `customKeyFilter` entries `(value, query, item)` — the whole
 * item as the third argument — which is what lets every field be
 * resolved/formatted here instead of denormalizing it onto every row.
 *
 * **`filterMode="union"` must still be set on the table.** Vuetify's other
 * mode, `"intersection"`, requires every registered custom filter AND at
 * least one default-filtered key to match, which would make a
 * description-only search fail because none of these five fields matched.
 *
 * @param getNameById - Resolves a booking type's display name; returns `""` for
 *   an unknown id, and `"".indexOf(nonEmpty)` is `-1`, so a booking pointing at
 *   a deleted type simply does not match.
 * @param getCompanyById - Resolves a stock's company name; returns `""` for a
 *   non-stock booking (`cStockID` 0) or an unknown stock, which never matches.
 * @param formatCurrency - Formats a raw amount the same way the table cell
 *   does (`n(value, "currency")`), so the search matches what's on screen.
 * @param formatDate - Formats a raw ISO `cBookDate` the same way the table
 *   cell does, returning `""` for an invalid/blank date (matching the blank
 *   cell) so the search matches what's on screen.
 * @returns A `custom-key-filter` object, keyed by the property it filters.
 */
export function createBookingSearchFilter(
    getNameById: (_id: number) => string,
    getCompanyById: (_id: number) => string,
    formatCurrency: (_value: number) => string,
    formatDate: (_isoDate: string) => string
): Record<string, (_value: unknown, _query: string, _item: unknown) => number> {
    const matchIndex = (text: string, query: string): number => {
        // Matches Vuetify's own defaultFilter contract: an index, or -1.
        return text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
    };

    const anyFieldMatches = (query: string, item: unknown): number => {
        // VDataTable does not pass customKeyFilter the raw row: it wraps every
        // item as {type, key, index, value, columns, raw} (only a *custom*
        // filter receives the whole item; the default one gets an extracted
        // field value). Reading `item.cDebit` off the wrapper is always
        // `undefined`, so unwrap first. Same `.raw ?? row` fallback as
        // CompanyContent.vue's `toStockIds`.
        const row = (item && typeof item === "object" && "raw" in item
            ? (item as { raw: unknown }).raw
            : item) as {
            cBookingTypeID?: number;
            cStockID?: number;
            cDebit?: number;
            cCredit?: number;
            cBookDate?: string;
        } | undefined;
        if (!row) return -1;

        if (row.cBookingTypeID !== undefined) {
            const typeMatch = matchIndex(getNameById(row.cBookingTypeID), query);
            if (typeMatch !== -1) return typeMatch;
        }
        if (row.cStockID !== undefined) {
            const companyMatch = matchIndex(getCompanyById(row.cStockID), query);
            if (companyMatch !== -1) return companyMatch;
        }
        if (row.cDebit !== undefined) {
            const debitMatch = matchIndex(formatCurrency(row.cDebit), query);
            if (debitMatch !== -1) return debitMatch;
        }
        if (row.cCredit !== undefined) {
            const creditMatch = matchIndex(formatCurrency(row.cCredit), query);
            if (creditMatch !== -1) return creditMatch;
        }
        if (row.cBookDate !== undefined) {
            const formatted = formatDate(row.cBookDate);
            if (formatted !== "") {
                const formattedMatch = matchIndex(formatted, query);
                if (formattedMatch !== -1) return formattedMatch;
            }
            // Preserve the raw-ISO substring match (e.g. a bare year) even
            // when the formatted text didn't match, or is blank because the
            // date is invalid — matchIndex("", nonEmptyQuery) is safely -1.
            const rawMatch = matchIndex(row.cBookDate, query);
            if (rawMatch !== -1) return rawMatch;
        }
        return -1;
    };

    const combined = (_value: unknown, query: string, item: unknown): number => {
        // An empty/nullish query means "no filter applied for this key" —
        // every row must still count as matching it. Or registering ANY
        // custom filter would hide every row the moment the search box is
        // empty (filterItems runs the per-item loop whenever
        // customKeyFilter is non-empty, even with an empty query).
        if (query == null || query.length === 0) return 0;
        return anyFieldMatches(query, item);
    };

    return {
        cBookingTypeID: combined,
        cStockID: combined,
        cDebit: combined,
        cCredit: combined,
        cBookDate: combined
    };
}
