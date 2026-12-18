/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {TRANSLATION_KEYS, type TranslationKeyType} from "@/domain/constants/ui/translationKeys";
import type {HeaderItem} from "@/domain/types";

const createHeaderItem = (
    t: (_key: string) => string,
    titleKey: TranslationKeyType,
    key: string,
    sortable = false
): HeaderItem => ({
    title: t(titleKey),
    align: "start",
    sortable,
    key
});

export const createDividendHeaders = (t: (_key: string) => string): readonly HeaderItem[] =>
    [
        createHeaderItem(t, TRANSLATION_KEYS.DIVIDEND_YEAR, "exDate"),
        createHeaderItem(t, TRANSLATION_KEYS.DIVIDEND_SUM, "sum")
    ] as const;

export const createWinLossHeaders = (t: (_key: string) => string): readonly HeaderItem[] =>
    [
        createHeaderItem(t, TRANSLATION_KEYS.WIN_LOSS_DATE, "bookDate"),
        createHeaderItem(t, TRANSLATION_KEYS.WIN_LOSS_COUNT, "count"),
        createHeaderItem(t, TRANSLATION_KEYS.WIN_LOSS_PROCEEDS, "proceeds"),
        createHeaderItem(t, TRANSLATION_KEYS.WIN_LOSS_SUM, "winLoss")
    ] as const;

export const createAccountingHeaders = (t: (_key: string) => string): readonly HeaderItem[] =>
    [
        createHeaderItem(t, TRANSLATION_KEYS.ACCOUNTING_NAME, "name"),
        createHeaderItem(t, TRANSLATION_KEYS.ACCOUNTING_SUM, "sum")
    ] as const;

export const createHomeHeaders = (t: (_key: string) => string): readonly HeaderItem[] =>
    [
        createHeaderItem(t, TRANSLATION_KEYS.HOME_ACTION, "mAction"),
        createHeaderItem(t, TRANSLATION_KEYS.HOME_DATE, "cBookDate"),
        // Resolved at render time from `cStockID` (blank for a non-stock
        // booking). Unsortable for the same reason as the booking-type column
        // below it: sorting by the key would order rows by stock id, not by name.
        createHeaderItem(t, TRANSLATION_KEYS.HOME_COMPANY, "cStockID"),
        // `cBookingTypeID` is the real field; the old "cBookingType" matched no
        // property on a BookingDb at all. Inert while the column is unsortable
        // and HomeContent renders every cell through its own `item` slot, but a
        // phantom key silently no-ops the moment someone enables sorting.
        //
        // Must STAY unsortable: the cell displays a resolved name
        // (bookingTypes.getNameById), so sorting by this key would order rows by
        // the type's auto-increment id — i.e. by creation order, not
        // alphabetically — which is not what the visible column implies.
        createHeaderItem(t, TRANSLATION_KEYS.HOME_BOOKING_TYPE, "cBookingTypeID"),
        createHeaderItem(t, TRANSLATION_KEYS.HOME_DEBIT, "cDebit"),
        createHeaderItem(t, TRANSLATION_KEYS.HOME_CREDIT, "cCredit"),
        createHeaderItem(t, TRANSLATION_KEYS.HOME_DESCRIPTION, "cDescription")
    ] as const;

export const createCompanyHeaders = (t: (_key: string) => string): readonly HeaderItem[] =>
    [
        createHeaderItem(t, TRANSLATION_KEYS.COMPANY_ACTION, "mAction"),
        createHeaderItem(t, TRANSLATION_KEYS.COMPANY_COMPANY, "cCompany", true),
        createHeaderItem(t, TRANSLATION_KEYS.COMPANY_ISIN, "cISIN"),
        createHeaderItem(t, TRANSLATION_KEYS.COMPANY_QF, "cQuarterDay"),
        createHeaderItem(t, TRANSLATION_KEYS.COMPANY_GM, "cMeetingDay"),
        createHeaderItem(t, TRANSLATION_KEYS.COMPANY_PORTFOLIO, "mPortfolio", true),
        createHeaderItem(t, TRANSLATION_KEYS.COMPANY_WIN_LOSS, "mChange"),
        createHeaderItem(t, TRANSLATION_KEYS.COMPANY_52LOW, "mMin"),
        createHeaderItem(t, TRANSLATION_KEYS.COMPANY_RATE, "mValue"),
        createHeaderItem(t, TRANSLATION_KEYS.COMPANY_52HIGH, "mMax")
    ] as const;

