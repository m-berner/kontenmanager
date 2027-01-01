# Encrypting the exported database file

Implemented on 2027-01-01 as described below. It replaces the decision of 2026-12-23 to keep backups as plain JSON only.

## Short answer

- Use the browser's built-in WebCrypto (`crypto.subtle`). No new dependency and no new permission.
- **Export:** the user may enter a password. A key is derived from it, and the finished, verified JSON is encrypted with it.
- **Import:** the file says itself that it is encrypted. The dialog then asks for the password, decrypts the file in
  memory, and continues with today's import unchanged.
- Without a password the export stays as it is now. Old plain backups stay importable.

## What it protects

- Protected: a backup file in the download folder, in a cloud folder, on a USB stick or in an email.
- Not protected: the live IndexedDB in the browser profile. That would be a different and much larger change.
- **A lost password makes the backup useless.** There is no recovery, and the app must say so before the export.

## Encryption

| Part           | Choice                                                                                            |
|----------------|---------------------------------------------------------------------------------------------------|
| Key derivation | PBKDF2, SHA-256, 600,000 iterations, random 16-byte salt per file                                 |
| Encryption     | AES-256-GCM, random 12-byte IV per file                                                           |
| Tampering      | GCM detects any change. The header fields are passed as `additionalData`, so they are covered too |
| Password text  | `normalize("NFC")` first, so that "ü" gives the same key on every device                          |

The password is never stored, logged or put into an error. The key is created as non-extractable.

## File format

Still a `.json` file, so the file picker and the suffix check need no change:

```json
{
  "format": "kontenmanager-encrypted-backup",
  "version": 1,
  "iterations": 600000,
  "salt": "<base64>",
  "iv": "<base64>",
  "data": "<base64, the encrypted backup JSON>"
}
```

`cDBVersion` stays unchanged, because the backup inside is the same as today. An older app version finds no
`sm.cDBVersion` in this file and rejects it as an invalid backup before it writes anything (`validateBackup`).

## Core code

New file `src/adapters/driven/backupCrypto.ts`:

```ts
async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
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

const headerBytes = (h: EncryptedHeader) =>
    new TextEncoder().encode(JSON.stringify([h.format, h.version, h.iterations, h.salt, h.iv]));

export async function encryptBackup(json: string, password: string): Promise<string> {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const header = {format: FORMAT, version: 1, iterations: 600_000, salt: toBase64(salt), iv: toBase64(iv)};
    const data = await crypto.subtle.encrypt(
        {name: "AES-GCM", iv, additionalData: headerBytes(header)},
        await deriveKey(password, salt, header.iterations),
        new TextEncoder().encode(json)
    );
    return JSON.stringify({...header, data: toBase64(new Uint8Array(data))});
}

export async function decryptBackup(file: EncryptedBackup, password: string): Promise<string> {
    const key = await deriveKey(password, fromBase64(file.salt), file.iterations);
    const plain = await crypto.subtle.decrypt(
        {name: "AES-GCM", iv: fromBase64(file.iv), additionalData: headerBytes(file)},
        key,
        fromBase64(file.data)
    );
    return new TextDecoder("utf-8", {fatal: true}).decode(plain);
}
```

`toBase64` must work in chunks (`btoa` with `String.fromCharCode(...bytes)` on a whole backup overflows the stack).
`Uint8Array.prototype.toBase64` is not an option while the unit tests run on Node 24, which does not have it.

## Changes, step by step

### E1: Export

- **Files:** `usecases/backup/export.ts`, `usecases/ports.ts`, `importExportAdapter.ts`, `useExportDialog.ts`,
  `ExportDatabase.vue`
- Encrypt after `verifyExportIntegrity`. Then decrypt the result once and compare it with the verified JSON, so that the
  written file is still proven to be readable.
- **Size limit:** base64 makes the file a third larger. `MAX_EXPORT_SIZE_KB` must be checked on the encrypted text,
  otherwise a 50 MB backup is written as 67 MB and the import refuses it (limit 64 MB).
- Dialog: a checkbox "Encrypt with a password", two password fields that must match, and the warning about a lost
  password. At least 12 characters.
- The dialog has no form to validate today (`skipValidation: true`). That must be replaced by a real `formRef`, or the
  password rules never run.

### E2: Import

- **Files:** `usecases/backup/import.ts`, `usecases/ports.ts`, `importExportAdapter.ts`, `useImportDialog.ts`,
  `ImportDatabase.vue`
- `readJsonFile` recognizes the `format` field. The usecase then asks for the password through a new input callback,
  before `validateBackup` and before every confirmation. Nothing is written at this point.
- Show the password field in the dialog as soon as an encrypted file is selected.
- **Wrong password:** own message, file stays selected, user can try again. GCM cannot tell a wrong password from a
  damaged file, so the text must name both: "Wrong password or damaged file."
- Check the header before use: known `version`, correct salt and IV length, `iterations` between 600,000 and 5,000,000.
  Without the upper limit a manipulated file could block the import for hours.
- Clear the password after a successful import, when another file is selected and when the dialog closes.

### E3: Texts and documentation

- New texts in `gui.json`, German and English.
- The privacy text says that exported backup files "are not encrypted". It must say that this depends on the export.
- Help text, `docs/export-database.md` and `docs/import-database.md` with their sequence diagrams.

### E4: Tests

- Unit: round trip with umlauts, wrong password, changed data, changed header, invalid header values, size limit after
  encryption, plain backup still importable, password in no log and no error.
- Dialogs: passwords differ, too short, retry after a wrong password.
- E2e: one encrypted export and import. To be run by you.

## Tried out

A throwaway script with the same steps, run in Node 24 on a 5 MB text:

- Encrypting took about 0.25 s, including the key derivation. A phone will be slower, not measured.
- Round trip correct, also with "ü" in composed and decomposed form.
- Wrong password, changed data and changed header were all rejected.
- The file grew by a third.

Not tried: Firefox itself, Firefox for Android, and WebCrypto under happy-dom in the unit tests.

## Decisions for you

1. **Optional or always?** Recommended: optional and off by default, so nobody loses a backup to a forgotten password.
2. **Minimum password length?** Recommended: 12 characters. The file can be attacked offline without a limit on attempts,
   so the password is the weakest part.

- **Decided 2027-01-01:** optional and off by default, at least 12 characters.
- **Status:** E1-E4 implemented with unit tests. Open: the e2e test for an encrypted export and import (not written),
  and a try in Firefox and on Android.
