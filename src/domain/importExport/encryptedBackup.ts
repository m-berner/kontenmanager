/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The file format of a password-protected backup, and the password rule.
 *
 * The encryption itself is in `adapters/driven/backupCrypto.ts`; this module
 * only says what such a file looks like.
 */

import type {EncryptedBackup} from "@/domain/types";

export const ENCRYPTED_BACKUP_FORMAT = "kontenmanager-encrypted-backup";

/**
 * Whoever has the file can try passwords without any limit, so the password
 * is the weakest part of the protection.
 */
export const MIN_BACKUP_PASSWORD_LENGTH = 12;

/**
 * Whether parsed backup JSON is a password-protected file. Says nothing about
 * the other header fields: `decryptBackupText` checks them before use.
 */
export function isEncryptedBackup(data: unknown): data is EncryptedBackup {
    return !!data && typeof data === "object" && (data as { format?: unknown }).format === ENCRYPTED_BACKUP_FORMAT;
}

/** Whether a password is long enough to protect a new backup. */
export function isBackupPasswordLongEnough(password: unknown): boolean {
    return typeof password === "string" && password.length >= MIN_BACKUP_PASSWORD_LENGTH;
}
