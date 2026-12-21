/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {
    fetchTextWithCacheFollowRedirect,
    fetchTextNoCache,
    fetchWithCache,
    MAX_CONCURRENT_PER_HOST,
    parseHTML
} from "@/adapters/driven/fetch/httpClient";
import {clearCache} from "@/adapters/driven/fetch/httpCache";

describe("httpClient", () => {
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        clearCache();
        fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    // A large depot used to send dozens of parallel requests to one site.
    describe("per-host concurrency limit", () => {
        function deferredFetches() {
            const pending: Array<() => void> = [];
            fetchMock.mockImplementation(() => new Promise<Response>((resolve) => {
                pending.push(() => resolve({ok: true, status: 200, text: async () => ""} as Response));
            }));
            return pending;
        }

        it(`runs at most ${MAX_CONCURRENT_PER_HOST} requests to one host at a time`, async () => {
            const pending = deferredFetches();
            const calls = Array.from({length: MAX_CONCURRENT_PER_HOST + 2}, (_, i) =>
                fetchTextNoCache(`https://one.example/${i}`));
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(MAX_CONCURRENT_PER_HOST));

            pending[0]?.();
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(MAX_CONCURRENT_PER_HOST + 1));
            pending.slice(1).forEach((resolve) => resolve());
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(MAX_CONCURRENT_PER_HOST + 2));
            pending.forEach((resolve) => resolve());

            await Promise.all(calls);
        });

        it("does not limit one host by another host's requests", async () => {
            const pending = deferredFetches();
            const calls = Array.from({length: MAX_CONCURRENT_PER_HOST}, (_, i) =>
                fetchTextNoCache(`https://one.example/${i}`));
            calls.push(fetchTextNoCache("https://two.example/"));

            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(MAX_CONCURRENT_PER_HOST + 1));
            pending.forEach((resolve) => resolve());
            await Promise.all(calls);
        });

        it("drops a waiting request on abort without ever fetching it", async () => {
            const pending = deferredFetches();
            const busy = Array.from({length: MAX_CONCURRENT_PER_HOST}, (_, i) =>
                fetchTextNoCache(`https://one.example/${i}`));
            const controller = new AbortController();
            const waiting = fetchTextNoCache("https://one.example/late", {signal: controller.signal});
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(MAX_CONCURRENT_PER_HOST));

            controller.abort(new DOMException("Aborted", "AbortError"));
            await expect(waiting).rejects.toBeTruthy();

            pending.forEach((resolve) => resolve());
            await Promise.all(busy);
            expect(fetchMock).toHaveBeenCalledTimes(MAX_CONCURRENT_PER_HOST);
            expect(fetchMock).not.toHaveBeenCalledWith("https://one.example/late", expect.anything());
        });

        // Queued time used to count against the request's own 30 s budget, so
        // the last wave of a large page timed out before it was ever sent.
        it("starts a waiting request's timeout only once it gets a slot", async () => {
            vi.useFakeTimers();
            // Like deferredFetches, but a fetch also rejects when its signal
            // aborts, as the real one does, so a timeout is observable.
            const pending: Array<() => void> = [];
            fetchMock.mockImplementation((_url: string, opts: RequestInit) => new Promise<Response>((resolve, reject) => {
                const signal = opts.signal as AbortSignal;
                signal.addEventListener("abort", () => reject(signal.reason), {once: true});
                pending.push(() => resolve({ok: true, status: 200, text: async () => ""} as Response));
            }));
            // The busy requests got their slots at once, so they do time out;
            // settled up front so those rejections are handled.
            const busy = Promise.allSettled(Array.from({length: MAX_CONCURRENT_PER_HOST}, (_, i) =>
                fetchTextNoCache(`https://one.example/${i}`)));
            const waiting = fetchTextNoCache("https://one.example/late");
            let waitingSettled = false;
            void waiting.then(() => {
                waitingSettled = true;
            }, () => {
                waitingSettled = true;
            });

            await vi.advanceTimersByTimeAsync(25_000);
            pending[0]?.();
            await vi.advanceTimersByTimeAsync(10_000);
            // 35 s after it was queued, but only 10 s after it got its slot.
            expect(fetchMock).toHaveBeenCalledTimes(MAX_CONCURRENT_PER_HOST + 1);
            expect(waitingSettled).toBe(false);

            pending.forEach((resolve) => resolve());
            await expect(waiting).resolves.toMatchObject({text: ""});
            await busy;
        });
    });

    describe("fetchTextNoCache retries and timeout", () => {
        it("returns the response on the first successful attempt", async () => {
            fetchMock.mockResolvedValue({ok: true, status: 200, text: async () => ""} as Response);

            const result = await fetchTextNoCache("https://example.com");

            expect(result.text).toBe("");
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("does not retry a non-retryable 4xx response and rejects", async () => {
            fetchMock.mockResolvedValue({ok: false, status: 404} as Response);

            await expect(fetchTextNoCache("https://example.com")).rejects.toThrow();
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("retries a 5xx response and succeeds on a later attempt", async () => {
            vi.useFakeTimers();
            fetchMock
                .mockResolvedValueOnce({ok: false, status: 503} as Response)
                .mockResolvedValueOnce({ok: true, status: 200, text: async () => ""} as Response);

            const promise = fetchTextNoCache("https://example.com");
            await vi.advanceTimersByTimeAsync(1000);
            const result = await promise;

            expect(result.text).toBe("");
            expect(fetchMock).toHaveBeenCalledTimes(2);
        });

        it("exhausts retries and rejects when a 5xx response never recovers", async () => {
            vi.useFakeTimers();
            fetchMock.mockResolvedValue({ok: false, status: 500} as Response);

            const promise = fetchTextNoCache("https://example.com");
            const expectation = expect(promise).rejects.toThrow();
            // Backoff of 1 s, then 2 s, between the three attempts.
            await vi.advanceTimersByTimeAsync(3000);

            await expectation;
            expect(fetchMock).toHaveBeenCalledTimes(3);
        });

        it("stops immediately without retrying when the caller's signal is already aborted", async () => {
            const controller = new AbortController();
            controller.abort();
            fetchMock.mockRejectedValue(new Error("aborted"));

            await expect(
                fetchTextNoCache("https://example.com", {signal: controller.signal})
            ).rejects.toThrow();
            // Not even one attempt: the per-host slot is refused before the
            // network call when the signal is already aborted.
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it("gives up via its internal 30-second timeout when the network call never settles", async () => {
            vi.useFakeTimers();
            fetchMock.mockImplementation(
                (_url: string, opts: RequestInit) =>
                    new Promise((_resolve, reject) => {
                        const signal = opts.signal as AbortSignal;
                        if (signal.aborted) {
                            reject(signal.reason);
                            return;
                        }
                        signal.addEventListener("abort", () => reject(signal.reason), {once: true});
                    })
            );

            const promise = fetchTextNoCache("https://example.com");
            const expectation = expect(promise).rejects.toThrow();
            await vi.advanceTimersByTimeAsync(30_000);

            await expectation;
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });
    });

    describe("fetchWithCache", () => {
        it("fetches and caches on a miss", async () => {
            fetchMock.mockResolvedValue({
                ok: true,
                status: 200,
                text: vi.fn().mockResolvedValue("<html lang=''>fresh</html>")
            } as unknown as Response);

            const result = await fetchWithCache("https://example.com/page");

            expect(result).toBe("<html lang=''>fresh</html>");
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("returns cached content on a hit without calling fetch again", async () => {
            fetchMock.mockResolvedValue({
                ok: true,
                status: 200,
                text: vi.fn().mockResolvedValue("<html lang=''>fresh</html>")
            } as unknown as Response);

            await fetchWithCache("https://example.com/page");
            const result = await fetchWithCache("https://example.com/page");

            expect(result).toBe("<html lang=''>fresh</html>");
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        // A body that stalls after the headers. Like a real fetch body, it
        // rejects once the signal handed to fetch() aborts, and never settles
        // otherwise.
        function stalledBodyResponse(signal: AbortSignal): Response {
            return {
                ok: true,
                status: 200,
                text: () => new Promise<string>((_resolve, reject) => {
                    signal.addEventListener("abort", () => reject(signal.reason), {once: true});
                })
            } as unknown as Response;
        }

        it("lets the caller's abort reach a body that stalls after the headers", async () => {
            fetchMock.mockImplementation(async (_url: string, init: RequestInit) =>
                stalledBodyResponse(init.signal as AbortSignal));
            const caller = new AbortController();

            const pending = fetchWithCache("https://example.com/stall", undefined, {signal: caller.signal});
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
            caller.abort(new Error("caller canceled"));

            await expect(pending).rejects.toBeDefined();
        });

        it("times out a body that stalls after the headers", async () => {
            vi.useFakeTimers();
            fetchMock.mockImplementation(async (_url: string, init: RequestInit) =>
                stalledBodyResponse(init.signal as AbortSignal));

            const pending = fetchTextWithCacheFollowRedirect("https://example.com/stall");
            const assertion = expect(pending).rejects.toBeDefined();
            await vi.advanceTimersByTimeAsync(30_000);

            await assertion;
        });
    });

    describe("fetchTextWithCacheFollowRedirect", () => {
        it("caches the response under both the original and the redirected URL", async () => {
            fetchMock.mockResolvedValue({
                ok: true,
                status: 200,
                url: "https://example.com/final",
                text: vi.fn().mockResolvedValue("<html lang=''>redirected</html>")
            } as unknown as Response);

            const first = await fetchTextWithCacheFollowRedirect("https://example.com/original");
            expect(first).toBe("<html lang=''>redirected</html>");
            expect(fetchMock).toHaveBeenCalledTimes(1);

            const second = await fetchTextWithCacheFollowRedirect("https://example.com/original");
            const third = await fetchWithCache("https://example.com/final");

            expect(second).toBe("<html lang=''>redirected</html>");
            expect(third).toBe("<html lang=''>redirected</html>");
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });
    });

    describe("parseHTML", () => {
        it("throws on empty input", async () => {
            await expect(parseHTML("")).rejects.toThrow();
        });

        it("parses HTML text into a Document", async () => {
            const doc = await parseHTML("<html lang=''><body><p>hi</p></body></html>");
            expect(doc.querySelector("p")?.textContent).toBe("hi");
        });
    });
});