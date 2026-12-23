/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {computed, type ComputedRef} from "vue";
import {useDisplay} from "vuetify";

/**
 * Below this window height the bars would take most of the screen, as on a
 * phone held sideways. Also used in style.css.
 */
const SHORT_HEIGHT = 500;

/**
 * Which layout fits the window. By size, not by platform: a narrow desktop
 * window has the same problem as a phone.
 *
 * - `compact`: narrower than Vuetify's `md` breakpoint (840px), where the full
 *   header does not fit. style.css repeats this width in its media queries.
 * - `narrow`: narrower than `sm` (600px), as a phone held upright. Two form fields
 *   side by side, or a 500px dialog, do not fit.
 * - `short`: too low for bars that stay in place; they scroll with the page.
 */
export function useCompactLayout(): {
    compact: ComputedRef<boolean>;
    narrow: ComputedRef<boolean>;
    short: ComputedRef<boolean>;
} {
    const {height, smAndDown, xs} = useDisplay();
    return {
        compact: computed(() => smAndDown.value),
        narrow: computed(() => xs.value),
        short: computed(() => height.value < SHORT_HEIGHT)
    };
}
