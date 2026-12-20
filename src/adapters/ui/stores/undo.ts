/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {defineStore} from "pinia";
import {ref} from "vue";

/** How long the undo toast stays offered after a deletion. */
export const UNDO_DURATION_MS = 10_000;

/**
 * The one pending "undo" of the last deletion (W4 in ISSUES.md), shown by
 * `UndoSnackbar.vue`.
 *
 * Only the last deletion can be undone: a new offer replaces the previous
 * one, and an offer expires after {@link UNDO_DURATION_MS}. An undo can run at
 * most once, because `take()` clears the offer before handing it out, so a
 * double click cannot restore the same records twice.
 *
 * The restore itself lives in the usecases (`restoreBookingUsecase`,
 * `restoreStockUsecase`, `restoreAccountUsecase`); this store only holds the
 * closure that calls one of them.
 *
 * @module stores/undo
 */
export const useUndoStore = defineStore("undo", () => {
    /** The offer on display, or `null`. `id` changes with every offer. */
    const current = ref<{ id: number; message: string } | null>(null);

    let action: (() => Promise<void>) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let counter = 0;

    /** Withdraws the offer, if any. */
    function dismiss(): void {
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
        current.value = null;
        action = null;
    }

    /**
     * Offers an undo for a deletion that just happened, replacing any older offer.
     *
     * @param message - What was deleted, shown next to the Undo button.
     * @param undo - Restores what was deleted.
     * @param durationMs - How long the offer stands.
     */
    function offer(message: string, undo: () => Promise<void>, durationMs: number = UNDO_DURATION_MS): void {
        dismiss();
        current.value = {id: ++counter, message};
        action = undo;
        timer = setTimeout(dismiss, durationMs);
    }

    /**
     * Hands out the pending undo and withdraws the offer, so it runs at most once.
     *
     * @returns The restore to run, or `null` when nothing is offered any more.
     */
    function take(): (() => Promise<void>) | null {
        const pending = action;
        dismiss();
        return pending;
    }

    return {current, offer, dismiss, take};
});
