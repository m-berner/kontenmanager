/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The settings a backup carries, and the check of each value.
 *
 * Left out on purpose, because they describe one browser profile and not a
 * choice of the user: the active account (the import selects one itself), the
 * time of the last export, the cached exchange rates and the debug switch.
 */

import {
    BROWSER_STORAGE,
    createThemes,
    CURRENCIES,
    DIALOG_ITEMS_PER_PAGE_OPTIONS,
    FETCH,
    ITEMS_PER_PAGE_OPTIONS,
    SETTINGS
} from "@/domain/constants";
import type {BackupSettings} from "@/domain/types";
import {isCurrencyPair} from "@/domain/utils/utils";

type Check = (_value: unknown) => unknown;

/** Keeps the value if it is one of `allowed`. */
const oneOf = (allowed: readonly unknown[]): Check => (value) =>
    allowed.includes(value) ? value : undefined;

/** Keeps the valid entries of a list, each once. An empty list is a valid choice. */
const listOf = (isValid: (_entry: string) => boolean): Check => (value) =>
    Array.isArray(value)
        ? [...new Set(value.filter((entry): entry is string => typeof entry === "string" && isValid(entry)))]
        : undefined;

const tablePageSize = oneOf(ITEMS_PER_PAGE_OPTIONS.map((option) => option.value));
const dialogPageSize = oneOf(DIALOG_ITEMS_PER_PAGE_OPTIONS.map((option) => option.value));

const CHECKS: Record<keyof BackupSettings, Check> = {
    [BROWSER_STORAGE.SKIN.key]: oneOf(Object.keys(createThemes((key) => key))),
    [BROWSER_STORAGE.CURRENCY.key]: oneOf(CURRENCIES.SUPPORTED),
    [BROWSER_STORAGE.SERVICE.key]: oneOf(Object.keys(FETCH.PROVIDERS)),
    [BROWSER_STORAGE.BOOKINGS_PER_PAGE.key]: tablePageSize,
    [BROWSER_STORAGE.STOCKS_PER_PAGE.key]: tablePageSize,
    [BROWSER_STORAGE.DIVIDENDS_PER_PAGE.key]: dialogPageSize,
    [BROWSER_STORAGE.WIN_LOSS_PER_PAGE.key]: dialogPageSize,
    [BROWSER_STORAGE.SUMS_PER_PAGE.key]: dialogPageSize,
    [BROWSER_STORAGE.EXCHANGES.key]: listOf(isCurrencyPair),
    [BROWSER_STORAGE.INDEXES.key]: listOf((entry) => Object.hasOwn(SETTINGS.INDEXES, entry)),
    [BROWSER_STORAGE.MATERIALS.key]: listOf((entry) => Object.hasOwn(SETTINGS.MATERIALS, entry)),
    [BROWSER_STORAGE.MARKETS.key]: listOf((entry) => entry.trim() !== "")
};

/**
 * The backup settings found in `source`, which may be anything: the stored
 * settings on export, a part of the file on import. A missing or unknown value
 * is left out, so the import keeps the current one. A backup written before
 * settings were included simply yields an empty object.
 */
export function pickBackupSettings(source: unknown): BackupSettings {
    if (!source || typeof source !== "object") return {};

    const picked: Record<string, unknown> = {};
    for (const [key, check] of Object.entries(CHECKS)) {
        const value = check((source as Record<string, unknown>)[key]);
        if (value !== undefined) picked[key] = value;
    }
    return picked as BackupSettings;
}
