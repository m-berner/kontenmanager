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
 * Without an explicit list, Vuetify's `useFilter` filters across **every property of the raw
 * booking**, so typing `5` would match any booking whose `cID`, `cStockID`, `cSoli`, … contains a 5,
 * although none of these is shown in the table.
 *
 * `cBookDate` is matched both as the raw ISO string and, via `createBookingSearchFilter`'s
 * `formatDate`, as the text the cell renders.
 *
 * Not `as const`: Vuetify's `filterKeys` prop is typed `string[]`, and a readonly tuple is not
 * assignable to it.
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
 * Builds the `custom-key-filter` entries for the columns whose rendered text differs from the raw
 * field Vuetify's default filter would match:
 *
 * - `cBookingTypeID`, `cStockID`: the row carries only a numeric id; the cell renders the type's name
 *   or the stock's company.
 * - `cDebit`/`cCredit`: the cell renders `n(value, "currency")`, e.g. "12,50 €" for 12.5.
 * - `cBookDate`: the cell renders a locale-formatted short date. Matched against BOTH that and the raw
 *   ISO string, because a bare year ("2024") may not appear in the short date (de-DE uses a 2-digit
 *   year).
 *
 * All five keys share the exact same function, which checks all five fields. That is deliberate: with
 * `filterMode="union"`, Vuetify keeps a row if EVERY custom filter matched, OR some *other*,
 * default-filtered key matched (`filter.js`). Independent per-key filters would drop a row matching
 * only by type name. One shared "does anything match?" function makes them agree, which gives the OR
 * semantics a search box needs.
 *
 * Vuetify passes `customKeyFilter` entries `(value, query, item)`, so every field can be
 * resolved/formatted here instead of denormalizing it onto every row.
 *
 * **`filterMode="union"` must be set on the table.** The other mode, `"intersection"`, requires every
 * custom filter AND at least one default-filtered key to match, which would make a description-only
 * search fail.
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
