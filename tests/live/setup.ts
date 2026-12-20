/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Makes the live checks see what the extension sees.
 *
 * Node's own `fetch` is the wrong client for this: bot protection judges the
 * TLS fingerprint, and Node's differs from Firefox's. On 2026-12-20
 * fx-rate.net answered Node with a Cloudflare challenge while real Firefox got
 * the page, so a Node-based check reported a broken FX source that works in
 * the extension. Here every request is a top-level navigation in Playwright's
 * Firefox (the browser the e2e suite already installs), and its response is
 * handed back to the providers as a normal `Response`.
 *
 * Each request gets a fresh browser context with JavaScript off, because the
 * extension's `fetch` runs no page script and sends no cookies to these
 * cross-origin sites. A shared, scripted context was more permissive than the
 * extension: a bot-protection interstitial (finanzen.net's Akamai page, whose
 * script set a cookie and then loaded the real page) ran, and later requests
 * passed on the cookie it left behind.
 *
 * DOMParser comes from happy-dom; the providers need nothing else from a DOM.
 */

import {readFile} from "node:fs/promises";

import {type Browser, firefox} from "@playwright/test";
import {Window} from "happy-dom";
import {afterAll, beforeAll} from "vitest";

const window = new Window();
(globalThis as unknown as { DOMParser: unknown }).DOMParser = window.DOMParser;

let browser: Browser | undefined;

beforeAll(async () => {
    browser = await firefox.launch();
});

afterAll(async () => {
    await browser?.close();
});

async function firefoxFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    if (!browser) throw new Error("live setup: Firefox is not running");
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (init?.signal?.aborted) throw init.signal.reason ?? new DOMException("Aborted", "AbortError");

    // One context per request: no cookies carried over, no page scripts (see
    // above), and requests may run in parallel.
    const context = await browser.newContext({javaScriptEnabled: false});
    const page = await context.newPage();
    // A file sent with `Content-Disposition: attachment` (the ECB's rates XML)
    // makes Firefox start a download, and `goto` fails. The extension's own
    // `fetch` ignores that header, so the download's content is the answer.
    const download = page.waitForEvent("download", {timeout: 30_000}).catch(() => null);
    try {
        let response;
        try {
            response = await page.goto(url, {waitUntil: "domcontentloaded", timeout: 30_000});
        } catch (err) {
            const file = await download;
            if (!file) throw err;
            const path = await file.path();
            const result = new Response(new Uint8Array(await readFile(path)), {status: 200});
            Object.defineProperty(result, "url", {value: file.url()});
            return result;
        }
        if (!response) throw new TypeError(`live setup: no response for ${url}`);
        const body = await response.body();
        const result = new Response(new Uint8Array(body), {
            status: response.status(),
            statusText: response.statusText(),
            headers: response.headers()
        });
        // A constructed Response has an empty url; the providers read the
        // final (post-redirect) URL from it.
        Object.defineProperty(result, "url", {value: response.url()});
        return result;
    } finally {
        await context.close();
    }
}

globalThis.fetch = firefoxFetch as typeof fetch;
