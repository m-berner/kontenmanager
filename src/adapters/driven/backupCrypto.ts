/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Encrypts and decrypts a backup with a password, using the browser's WebCrypto:
 * PBKDF2-SHA-256 derives the key, AES-256-GCM encrypts and detects any change.
 *
 * The password must never appear in a log or an error.
 */

import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {ENCRYPTED_BACKUP_FORMAT, isBackupPasswordLongEnough} from "@/domain/importExport/encryptedBackup";
import type {EncryptedBackup} from "@/domain/types";

const FORMAT_VERSION = 1;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const ITERATIONS = 600_000;
/** Without a limit, a manipulated file could keep the import busy for hours. */
const MAX_ITERATIONS = 5_000_000;
/** Bytes per `String.fromCharCode` call; all at once would overflow the stack. */
const BASE64_CHUNK = 0x8000;

type Bytes = Uint8Array<ArrayBuffer>;
type Header = Omit<EncryptedBackup, "data">;

function toBase64(bytes: Bytes): string {
    const parts: string[] = [];
    for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
        parts.push(String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK)));
    }
    return btoa(parts.join(""));
}

function fromBase64(text: string): Bytes {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

async function deriveKey(password: string, salt: Bytes, iterations: number): Promise<CryptoKey> {
    // NFC: devices type "ü" as one character or as two, and both must give the same key.
    const material = await crypto.subtle.importKey(
        "raw", new TextEncoder().encode(password.normalize("NFC")), "PBKDF2", false, ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
        {name: "PBKDF2", hash: "SHA-256", salt, iterations},
        material,
        {name: "AES-GCM", length: 256},
        false,
        ["encrypt", "decrypt"]
    );
}

/** The header as authenticated data, so that a change to it is detected too. */
function headerBytes(header: Header): Bytes {
    return new TextEncoder().encode(
        JSON.stringify([header.format, header.version, header.iterations, header.salt, header.iv])
    );
}

/** Decodes the binary fields, or throws "invalid backup format" if any header field is unusable. */
function readFields(file: EncryptedBackup): { salt: Bytes; iv: Bytes; data: Bytes } {
    try {
        const salt = fromBase64(file.salt);
        const iv = fromBase64(file.iv);
        const data = fromBase64(file.data);
        if (
            file.version === FORMAT_VERSION &&
            Number.isInteger(file.iterations) &&
            file.iterations >= ITERATIONS &&
            file.iterations <= MAX_ITERATIONS &&
            salt.length === SALT_BYTES &&
            iv.length === IV_BYTES
        ) {
            return {salt, iv, data};
        }
    } catch {
        // Not base64: reported below like any other unusable field.
    }
    throw appError(ERROR_DEFINITIONS.IMPORT_EXPORT_SERVICE.B.CODE, ERROR_CATEGORY.VALIDATION, false);
}

/**
 * @param file - The parsed encrypted file
 * @param password - The password to try
 * @returns The backup JSON, or `null` if the password is wrong or the file
 *   damaged. AES-GCM cannot tell the two apart.
 * @throws AppError if a header field is missing or not supported
 */
export async function decryptBackupText(file: EncryptedBackup, password: string): Promise<string | null> {
    const {salt, iv, data} = readFields(file);
    const key = await deriveKey(password, salt, file.iterations);

    let plain: ArrayBuffer;
    try {
        plain = await crypto.subtle.decrypt(
            {name: "AES-GCM", iv, additionalData: headerBytes(file)}, key, data
        );
    } catch (err) {
        if ((err as { name?: unknown } | null)?.name === "OperationError") return null;
        throw err;
    }
    return new TextDecoder().decode(plain);
}

/**
 * @param json - The backup JSON
 * @param password - The password to protect it with
 * @returns The text of the encrypted file
 * @throws AppError if the password is too short, or if the result cannot be
 *   decrypted back to `json`
 */
export async function encryptBackupText(json: string, password: string): Promise<string> {
    // The dialog checks this too. Here it makes sure that no path writes a
    // file that looks protected but is not.
    if (!isBackupPasswordLongEnough(password)) {
        throw appError(ERROR_DEFINITIONS.IMPORT_EXPORT_SERVICE.PASSWORD.CODE, ERROR_CATEGORY.VALIDATION, false);
    }

    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const header: Header = {
        format: ENCRYPTED_BACKUP_FORMAT,
        version: FORMAT_VERSION,
        iterations: ITERATIONS,
        salt: toBase64(salt),
        iv: toBase64(iv)
    };
    const data = await crypto.subtle.encrypt(
        {name: "AES-GCM", iv, additionalData: headerBytes(header)},
        await deriveKey(password, salt, ITERATIONS),
        new TextEncoder().encode(json)
    );
    const text = JSON.stringify({...header, data: toBase64(new Uint8Array(data))});

    // Read back from the text that is written, so an unreadable backup is
    // noticed now and not when it is needed.
    if (await decryptBackupText(JSON.parse(text) as EncryptedBackup, password) !== json) {
        throw appError(ERROR_DEFINITIONS.IMPORT_EXPORT_SERVICE.ENCRYPT.CODE, ERROR_CATEGORY.VALIDATION, false);
    }
    return text;
}
