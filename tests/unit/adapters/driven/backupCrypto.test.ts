/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeAll, describe, expect, it} from "vitest";
import {decryptBackupText, encryptBackupText} from "@/adapters/driven/backupCrypto";
import {ERROR_DEFINITIONS} from "@/domain/errors";
import {isEncryptedBackup} from "@/domain/importExport/encryptedBackup";
import type {EncryptedBackup} from "@/domain/types";

const {B, PASSWORD: TOO_SHORT} = ERROR_DEFINITIONS.IMPORT_EXPORT_SERVICE;
const PASSWORD = "Schlüssel-für-Müller";
// Longer than one base64 chunk, and not a multiple of it.
const JSON_TEXT = JSON.stringify({company: "Müller €", filler: "x".repeat(100_001)});

let text: string;
let file: EncryptedBackup;

beforeAll(async () => {
    text = await encryptBackupText(JSON_TEXT, PASSWORD);
    file = JSON.parse(text);
});

// Deriving the key is slow on purpose, more so with coverage on a busy computer.
describe("backupCrypto", {timeout: 30_000}, () => {
    it("gives back the exact text, and the file shows neither content nor password", async () => {
        expect(await decryptBackupText(file, PASSWORD)).toBe(JSON_TEXT);
        expect(isEncryptedBackup(file)).toBe(true);
        expect(text).not.toContain("filler");
        expect(text).not.toContain(PASSWORD);
    });

    it("accepts the same password typed with combining characters", async () => {
        expect(PASSWORD.normalize("NFD")).not.toBe(PASSWORD);
        expect(await decryptBackupText(file, PASSWORD.normalize("NFD"))).toBe(JSON_TEXT);
    });

    it("uses a new salt and a new IV for every file", async () => {
        const other = JSON.parse(await encryptBackupText(JSON_TEXT, PASSWORD)) as EncryptedBackup;
        expect(other.salt).not.toBe(file.salt);
        expect(other.iv).not.toBe(file.iv);
        expect(other.data).not.toBe(file.data);
    });

    it("returns null for a wrong password", async () => {
        expect(await decryptBackupText(file, `${PASSWORD} `)).toBeNull();
    });

    it.each([
        ["data", (f: EncryptedBackup) => ({...f, data: (f.data.startsWith("A") ? "B" : "A") + f.data.slice(1)})],
        ["iteration count", (f: EncryptedBackup) => ({...f, iterations: f.iterations + 1})]
    ])("returns null when the %s was changed", async (_name, change) => {
        expect(await decryptBackupText(change(file), PASSWORD)).toBeNull();
    });

    it.each([
        ["unknown version", {version: 2}],
        ["too few iterations", {iterations: 1}],
        ["far too many iterations", {iterations: 4_000_000_000}],
        ["an iteration count that is no number", {iterations: "600000"}],
        ["short salt", {salt: "AAAA"}],
        ["short IV", {iv: "AAAA"}],
        ["salt that is not base64", {salt: "%%%"}],
        ["missing data", {data: undefined}]
    ])("refuses a file with %s", async (_name, change) => {
        await expect(decryptBackupText({...file, ...change} as never, PASSWORD))
            .rejects.toMatchObject({code: B.CODE});
    });

    it.each(["", "elevenchars"])("refuses to encrypt with the short password '%s'", async (password) => {
        const error = await encryptBackupText(JSON_TEXT, password).catch((err: unknown) => err);
        expect(error).toMatchObject({code: TOO_SHORT.CODE});
        if (password) expect(JSON.stringify(error) + String(error)).not.toContain(password);
    });
});
