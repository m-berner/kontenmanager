/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {CACHE_POLICY} from "@/domain/constants";
import {clearCache, getCache, getCacheStats, setCache} from "@/adapters/driven/fetch/httpCache";

// The module keeps a single process-wide cache Map, so each test must start
// from a clean slate and restore real timers afterward.
describe("adapters/driven/fetch/httpCache", () => {
    beforeEach(() => {
        clearCache();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("returns null for a key that was never set", () => {
        expect(getCache("missing")).toBeNull();
    });

    it("returns a previously cached value", () => {
        setCache("key", "value");
        expect(getCache("key")).toBe("value");
    });

    it("expires an entry once its age exceeds the given TTL", () => {
        vi.useFakeTimers();
        setCache("key", "value");

        vi.advanceTimersByTime(1001); // strictly greater than the 1000ms TTL
        expect(getCache("key", 1000)).toBeNull();
    });

    it("expires an entry from the future, which a clock that was set back leaves behind", () => {
        vi.useFakeTimers();
        setCache("key", "value");

        vi.setSystemTime(Date.now() - 3_600_000);
        expect(getCache("key", 1000)).toBeNull();
    });

    // getCache used to honor ONLY the reader's TTL, so the same cached body had
    // different expiry semantics depending on who looked it up: quote endpoints
    // write with the short QUOTE_TTL_MS, but fetchWithCache's default is the much
    // longer DEFAULT_HTTP_TTL_MS — a reader using the default could serve a quote
    // long past the age its writer intended.
    it("honors the writer's TTL even when the reader asks for a longer one", () => {
        vi.useFakeTimers();
        setCache("key", "value", 1000); // writer: 1s

        vi.advanceTimersByTime(1500);
        expect(getCache("key", 60_000)).toBeNull(); // reader asked for 60s
    });

    it("honors the reader's TTL when it is the stricter of the two", () => {
        vi.useFakeTimers();
        setCache("key", "value", 60_000); // writer: 60s

        vi.advanceTimersByTime(1500);
        expect(getCache("key", 1000)).toBeNull(); // reader asked for 1s
    });

    it("keeps the entry while it is fresh under both TTLs", () => {
        vi.useFakeTimers();
        setCache("key", "value", 60_000);

        vi.advanceTimersByTime(500);
        expect(getCache("key", 1000)).toBe("value");
    });

    it("keeps an entry that is younger than the given TTL", () => {
        vi.useFakeTimers();
        setCache("key", "value");

        vi.advanceTimersByTime(999);
        expect(getCache("key", 1000)).toBe("value");
    });

    it("deletes an expired entry on read so it does not linger in stats", () => {
        vi.useFakeTimers();
        setCache("key", "value");
        vi.advanceTimersByTime(1001);

        getCache("key", 1000);

        expect(getCacheStats().keys).not.toContain("key");
    });

    it("clearCache() removes every entry", () => {
        setCache("a", "1");
        setCache("b", "2");

        clearCache();

        expect(getCacheStats()).toEqual({size: 0, keys: []});
    });

    it("getCacheStats() reports the current size and keys", () => {
        setCache("a", "1");
        setCache("b", "2");

        const stats = getCacheStats();
        expect(stats.size).toBe(2);
        expect(stats.keys.sort()).toEqual(["a", "b"]);
    });

    it("prunes expired entries once the cache grows past 100 items", () => {
        vi.useFakeTimers();

        // One stale entry, added before the default TTL window.
        setCache("stale", "old");
        vi.advanceTimersByTime(6 * 60 * 1000); // > DEFAULT_HTTP_TTL_MS (5 min)

        // Fill past the 100-item cleanup threshold with fresh entries.
        for (let i = 0; i < 100; i++) {
            setCache(`fresh-${i}`, String(i));
        }

        expect(getCacheStats().keys).not.toContain("stale");
        expect(getCache("fresh-99")).toBe("99");
    });

    // Without the cap, a long session with many stocks would keep every page.
    it("drops the oldest entries when more fresh ones than the cap are stored", () => {
        vi.useFakeTimers();
        const max = CACHE_POLICY.MAX_HTTP_CACHE_ENTRIES;

        for (let i = 0; i < max + 2; i++) {
            setCache(`fresh-${i}`, String(i));
            vi.advanceTimersByTime(1);
        }

        const {size, keys} = getCacheStats();
        expect(size).toBe(max);
        expect(keys).not.toContain("fresh-0");
        expect(keys).not.toContain("fresh-1");
        expect(keys).toContain("fresh-2");
    });
});
