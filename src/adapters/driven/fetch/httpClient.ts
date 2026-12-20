/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {CACHE_POLICY, ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS, serializeError} from "@/domain/errors";
import {log} from "@/domain/utils/utils";

import {getCache, setCache} from "@/adapters/driven/fetch/httpCache";

/**
 * Resolves after `ms` milliseconds.
 * Resolves immediately (without delay) if `signal` is already aborted or fires during the wait,
 * so the retry loop can re-check the signal on the very next iteration instead of waiting the
 * full backoff period after a caller cancellation.
 */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        signal?.addEventListener("abort", () => {
            clearTimeout(t);
            resolve();
        }, {once: true});
    });
}

/**
 * At most this many requests run against one host at a time; the rest wait.
 *
 * A quote refresh fires one request per stock on the page, and the holding
 * sweep walks every page, so a large depot sent dozens of parallel requests to
 * one site — the usual trigger for bot protection like the one that blocked
 * finanzen.net (removed for it in 2026-12). Four keeps a page's quotes fast
 * while bounding the burst.
 */
export const MAX_CONCURRENT_PER_HOST = 4;

const hostSlots = new Map<string, { active: number; waiting: Array<() => void> }>();

function hostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}

/**
 * Waits for a free slot for `host` and returns its release function. Rejects
 * with the signal's reason if aborted while waiting, without taking a slot.
 */
function acquireHostSlot(host: string, signal: AbortSignal): Promise<() => void> {
    let slots = hostSlots.get(host);
    if (!slots) {
        slots = {active: 0, waiting: []};
        hostSlots.set(host, slots);
    }
    const state = slots;
    let released = false;
    const release = (): void => {
        if (released) return;
        released = true;
        const next = state.waiting.shift();
        if (next) {
            next(); // the slot passes straight to the next waiter
        } else {
            state.active--;
            if (state.active === 0) hostSlots.delete(host);
        }
    };

    if (signal.aborted) return Promise.reject(signal.reason);
    if (state.active < MAX_CONCURRENT_PER_HOST) {
        state.active++;
        return Promise.resolve(release);
    }
    return new Promise<() => void>((resolve, reject) => {
        const grant = (): void => {
            signal.removeEventListener("abort", onAbort);
            resolve(release);
        };
        const onAbort = (): void => {
            const index = state.waiting.indexOf(grant);
            if (index >= 0) state.waiting.splice(index, 1);
            reject(signal.reason);
        };
        state.waiting.push(grant);
        signal.addEventListener("abort", onAbort, {once: true});
    });
}

/**
 * Performs a fetch request with automatic retries on failure.
 * Includes 30-second timeout and exponential backoff between attempts.
 *
 * @param url - The URL to fetch
 * @param options - Optional fetch configuration
 * @param maxRetries - Maximum retry attempts (default: 3)
 * @returns Response object from successful fetch
 * @throws {@link AppError} When all retry attempts fail
 */
export async function fetchWithRetry(
    url: string,
    options: RequestInit = {},
    maxRetries = 3
): Promise<Response> {
    return fetchAndRead(url, options, maxRetries, async (response) => response);
}

/**
 * The retry/timeout core of `fetchWithRetry`, which also runs `read` on the
 * successful response INSIDE the timeout and caller-abort protection.
 *
 * `fetchWithRetry` cleared its 30 s timer and removed the caller-abort
 * listener as soon as the headers arrived, and the callers then read the body
 * with neither: a provider that sent headers and stalled the body left that
 * request, and the whole Promise.all/allSettled around it, pending forever,
 * out of reach of CompanyContent's abort. Reading the body here keeps both in
 * force until the text is in.
 */
async function fetchAndRead<T>(
    url: string,
    options: RequestInit,
    maxRetries: number,
    read: (_response: Response) => Promise<T>
): Promise<T> {
    const controller = new AbortController();
    const TIMEOUT_MS = 30_000;
    const timeoutReason = appError(
        ERROR_DEFINITIONS.SERVICES.FETCH.A.CODE,
        ERROR_CATEGORY.NETWORK,
        true,
        {url, timeoutMs: TIMEOUT_MS, reason: "timeout"}
    );
    // Started when the first host slot is granted, not here: time spent queued
    // behind MAX_CONCURRENT_PER_HOST is not this request's own time. A 13-stock
    // page runs in four waves per host, and on a slow host the last wave used
    // to time out while waiting, reported as failed quotes although the host
    // answered every request it got. The wait stays bounded: every request
    // ahead holds its slot for at most its own budget, and a caller abort
    // still cancels a waiting request.
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let lastStatus: number | undefined;
    let lastError: unknown;

    // Always enforce our own timeout, but still respect any caller-provided abort signal.
    // We do this by always passing our controller signal to fetch and mirroring the
    // caller abort into it.
    const callerSignal = options.signal;
    const onCallerAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) {
        controller.abort(callerSignal.reason);
    } else {
        callerSignal?.addEventListener("abort", onCallerAbort, {once: true});
    }

    try {
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                // Do not pass the caller signal directly, otherwise the timeout abort above
                // would be bypassed when a caller supplies its own signal.
                const {signal: _ignoredSignal, ...restOptions} = options;
                // Held for the request and the body read only, not for the
                // backoff between attempts.
                const release = await acquireHostSlot(hostOf(url), controller.signal);
                timeoutId ??= setTimeout(() => controller.abort(timeoutReason), TIMEOUT_MS);
                let response: Response;
                try {
                    response = await fetch(url, {
                        ...restOptions,
                        signal: controller.signal
                    });
                    if (response.ok) {
                        return await read(response);
                    }
                } finally {
                    release();
                }

                lastStatus = response.status;
                // Only retry on rate-limit (429) or server errors (5xx); client errors are final.
                const isRetryable = response.status === 429 || response.status >= 500;

                if (!isRetryable || attempt === maxRetries) {
                    break;
                }

                await delay(1000 * attempt, controller.signal); // 1 s, 2 s, … per attempt
            } catch (error) {
                // Prefer a structured abort reason (e.g., timeout AppError) if available.
                lastError =
                    controller.signal.aborted && controller.signal.reason !== undefined
                        ? controller.signal.reason
                        : error;

                // Caller cancellation should stop immediately (no retries).
                if (controller.signal.aborted && controller.signal.reason !== timeoutReason) {
                    throw lastError;
                }

                // The timeout is a budget for the WHOLE call, not per attempt:
                // one controller and one timer are created before the loop and
                // shared by every attempt. Once it fires, the signal stays
                // aborted forever. So every remaining iteration would call
                // fetch() with an already-aborted signal (instant AbortError)
                // and delay() would return immediately (its own aborted-signal
                // fast path) — spinning through the retry budget doing no work
                // before throwing the timeout error anyway. Stop here instead
                // and let the throw below report it.
                if (controller.signal.reason === timeoutReason) {
                    break;
                }

                if (attempt < maxRetries) {
                    await delay(1000 * attempt, controller.signal); // 1 s, 2 s, … per attempt
                }
            }
        }
    } finally {
        clearTimeout(timeoutId);
        callerSignal?.removeEventListener("abort", onCallerAbort);
    }

    throw appError(ERROR_DEFINITIONS.SERVICES.FETCH.A.CODE, ERROR_CATEGORY.NETWORK, true, {
        url,
        maxRetries,
        lastStatus,
        lastError: serializeError(lastError)
    });
}

/**
 * Fetches a body as text together with its final (post-redirect) URL, with
 * `fetchWithRetry`'s retry/timeout/abort handling kept in force while the body
 * is read — and deliberately WITHOUT caching it.
 *
 * For large pages a caller reduces to a few values (onvista's ~700 KB stock
 * page, read only for two dates): caching the whole body per stock would hold
 * megabytes for the TTL, so the caller caches its extracted result instead.
 *
 * @param url - URL to fetch
 * @param options - Fetch options forwarded to the underlying HTTP call
 * @returns The body text and the response's final URL (`url` if none reported)
 */
export async function fetchTextNoCache(
    url: string,
    options: RequestInit = {}
): Promise<{ text: string; responseUrl: string }> {
    return fetchAndRead(url, options, 3, async (response) => ({
        text: await response.text(),
        responseUrl: response.url || url
    }));
}

/**
 * Fetches text content with automatic caching.
 * Returns cached content if available and not expired.
 *
 * @param url - URL to fetch; also used as the cache key
 * @param ttl - Cache time-to-live in milliseconds (default: 5 minutes)
 * @param options - Fetch options forwarded to the underlying HTTP call
 * @returns Cached or freshly fetched text content
 */
export async function fetchWithCache(
    url: string,
    ttl = CACHE_POLICY.DEFAULT_HTTP_TTL_MS,
    options: RequestInit = {}
): Promise<string> {
    // `!== null` rather than a truthiness test: `getCache` already returns
    // `entry.data` for a cached empty body, and `""` is falsy — so an empty
    // response was read as a miss and re-fetched on *every* call, defeating both
    // the cache and its TTL for that URL while `setCache` rewrote the same empty
    // body each time. `null` is the only value that means "not cached".
    const cached = getCache(url, ttl);
    if (cached !== null) {
        log(`SERVICES fetch: Cache hit for ${url}`);
        return cached;
    }

    log(`SERVICES fetch: Cache miss for ${url}, fetching...`);
    const text = await fetchAndRead(url, options, 3, (response) => response.text());

    setCache(url, text, ttl);
    return text;
}

/**
 * Fetches text content while following redirects to the canonical URL.
 * Caches the returned HTML under both the original URL and the final (redirected) URL,
 * so the next lookups under either key hit the cache.
 *
 * @param url - URL to fetch
 * @param ttl - Cache time-to-live in milliseconds (default: 5 minutes)
 * @param options - Fetch options forwarded to the underlying HTTP call
 * @returns Fetched text content
 */
export async function fetchTextWithCacheFollowRedirect(
    url: string,
    ttl = CACHE_POLICY.DEFAULT_HTTP_TTL_MS,
    options: RequestInit = {}
): Promise<string> {
    // `!== null` — see the note in `fetchWithCache`; a cached empty body is a
    // hit, not a miss.
    const cached = getCache(url, ttl);
    if (cached !== null) {
        log(`SERVICES fetch: Cache hit for ${url}`);
        return cached;
    }

    log(`SERVICES fetch: Cache miss for ${url}, fetching (follow redirect)...`);
    const {text, responseUrl} = await fetchAndRead(url, options, 3, async (response) => ({
        text: await response.text(),
        responseUrl: response.url
    }));

    // Cache under the canonical/final URL; also store an alias under the original
    // URL so callers that always pass the same URL still get a cache hit.
    const finalUrl = responseUrl || url;
    setCache(finalUrl, text, ttl);
    if (finalUrl !== url) {
        setCache(url, text, ttl);
    }
    return text;
}

/**
 * Parses HTML string into a Document object for DOM manipulation.
 *
 * @param text - HTML content as string
 * @returns Parsed Document object
 * @throws {@link AppError} When text is empty or invalid
 */
export async function parseHTML(text: string): Promise<Document> {
    if (!text) {
        throw appError(
            ERROR_DEFINITIONS.SERVICES.FETCH.B.CODE,
            ERROR_CATEGORY.VALIDATION,
            false
        );
    }
    return new DOMParser().parseFromString(text, "text/html");
}