/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Leaves the company view when the active account has no depot.
 *
 * HeaderBar hides the company link when `isDepot` is false, but the view can still be open, after an
 * account switch or a reload on `#/company`. Its actions make no sense there: a stock added to an
 * account without a depot could never be bought (it has no Buy/Sell booking types). An account whose
 * depot was switched off keeps its stocks and types, and this guard deliberately hides those too, like
 * the header link.
 *
 * Gated on `isInitialized`: before the records load, `isDepot` is false for every account and would
 * bounce a depot user too.
 *
 * Extracted from AppIndex so it can be tested (a `<script setup>` block is not importable).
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
