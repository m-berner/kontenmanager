/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Leaves the company view when the active account has no depot.
 *
 * HeaderBar hides the company link when `isDepot` is false, but nothing used
 * to navigate AWAY from the view, so switching the title-bar account to one
 * without a depot — or reloading on `#/company` with such an account active —
 * left the company page open, with its add-stock / fade-in / update-quotes
 * actions. For an account created without a depot the list is empty, and a
 * stock added there could never be bought (it has no Buy/Sell booking types).
 * An account whose depot was switched off later still keeps its stocks and
 * types — turning `cWithDepot` off deletes nothing — and this guard
 * deliberately hides those too: "no depot" means "no company view", as the
 * hidden header link already implies.
 *
 * Gated on `isInitialized`: before the records load, `isDepot` is false for
 * every account and would bounce a depot user too.
 *
 * Extracted from AppIndex so it can be tested (a `<script setup>` block is not
 * importable).
 */

import {watch, type WatchStopHandle} from "vue";

export function watchCompanyViewGuard(sources: {
    isInitialized: () => boolean;
    isDepot: () => boolean;
    currentView: () => string;
    leave: () => void;
}): WatchStopHandle {
    return watch(
        [sources.isInitialized, sources.isDepot, sources.currentView],
        ([ready, depot, view]) => {
            if (ready && !depot && view === "company") sources.leave();
        }
    );
}
