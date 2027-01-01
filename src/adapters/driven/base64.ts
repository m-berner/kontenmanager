/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** Binary data as base64 text, for values stored in JSON. */

export type Bytes = Uint8Array<ArrayBuffer>;

/** Bytes per `String.fromCharCode` call; all at once would overflow the stack. */
const BASE64_CHUNK = 0x8000;

export function toBase64(bytes: Bytes): string {
    const parts: string[] = [];
    for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
        parts.push(String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK)));
    }
    return btoa(parts.join(""));
}

/** @throws DOMException if `text` is not base64 */
export function fromBase64(text: string): Bytes {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}
