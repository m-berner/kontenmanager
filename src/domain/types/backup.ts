/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import type {StorageDataType} from "@/domain/types/adapter";
import type {AccountDb, BookingDb, BookingTypeDb, StockDb} from "@/domain/types/domain";

export interface BackupMetadata {
    /**
     * The writing app's manifest version, verbatim (e.g. `"1.10.0"`).
     *
     * A string, because encoding it as a number loses the order (`1.10.0` vs. `1.2.10`) and collapses
     * distinct versions (`1.2.3` and `12.3`). Nothing reads it today: `validateBackup` gates on
     * `cDBVersion`.
     */
    cVersion: string;
    cDBVersion: number;
    cEngine: string;
}

/** The settings carried by a backup, under their storage keys; see `pickBackupSettings`. */
export type BackupSettings = Omit<
    StorageDataType,
    "sActiveAccountId" | "sLastExport" | "sLastFxRates" | "sDebugLogs"
>;

export interface ModernBackupData {
    sm: BackupMetadata;
    accounts: AccountDb[];
    bookings: BookingDb[];
    bookingTypes: BookingTypeDb[];
    stocks: StockDb[];
    /** Missing in backups written before 2026-12-23. */
    settings?: BackupSettings;
}

/**
 * Backup file format is versioned via `sm.cDBVersion`.
 */
export type BackupData = ModernBackupData;

/** A password-protected backup file; see `adapters/driven/backupCrypto.ts`. Binary fields are base64. */
export interface EncryptedBackup {
    format: string;
    version: number;
    /** PBKDF2 iterations. */
    iterations: number;
    salt: string;
    iv: string;
    /** The encrypted backup JSON. */
    data: string;
}

export interface BackupValidationResult {
    isValid: boolean;
    version: number;
    error?: string;
}
