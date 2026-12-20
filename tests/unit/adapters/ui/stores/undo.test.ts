/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {setActiveTestPinia} from "@test/pinia";
import {UNDO_DURATION_MS, useUndoStore} from "@/adapters/ui/stores/undo";

describe("Undo Store", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        setActiveTestPinia();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("offers nothing by default", () => {
        const undo = useUndoStore();

        expect(undo.current).toBeNull();
        expect(undo.take()).toBeNull();
    });

    it("shows an offer and hands out its restore once", async () => {
        const undo = useUndoStore();
        const restore = vi.fn().mockResolvedValue(undefined);

        undo.offer("Booking deleted", restore);
        expect(undo.current?.message).toBe("Booking deleted");

        const taken = undo.take();
        expect(undo.current).toBeNull();
        await taken!();
        expect(restore).toHaveBeenCalledTimes(1);

        // A second click finds nothing, so the records cannot be restored twice.
        expect(undo.take()).toBeNull();
    });

    it("expires after UNDO_DURATION_MS", () => {
        const undo = useUndoStore();
        undo.offer("Booking deleted", vi.fn());

        vi.advanceTimersByTime(UNDO_DURATION_MS - 1);
        expect(undo.current).not.toBeNull();
        vi.advanceTimersByTime(1);
        expect(undo.current).toBeNull();
        expect(undo.take()).toBeNull();
    });

    it("replaces an older offer, whose timer then no longer ends the new one", () => {
        const undo = useUndoStore();
        const first = vi.fn();
        const second = vi.fn();

        undo.offer("first", first);
        const firstId = undo.current!.id;
        vi.advanceTimersByTime(UNDO_DURATION_MS - 1000);
        undo.offer("second", second);

        expect(undo.current?.message).toBe("second");
        expect(undo.current!.id).not.toBe(firstId);
        // The first offer's timer would have fired here.
        vi.advanceTimersByTime(1000);
        expect(undo.current?.message).toBe("second");
        expect(undo.take()).toBe(second);
    });

    it("dismiss withdraws the offer and its timer", () => {
        const undo = useUndoStore();
        undo.offer("Booking deleted", vi.fn());

        undo.dismiss();

        expect(undo.current).toBeNull();
        expect(undo.take()).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
    });
});
