/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {computed, onMounted, onUnmounted, ref} from "vue";

import {log} from "@/domain/utils/utils";

/**
 * Composable providing a simple, declarative API for registering keyboard shortcuts.
 *
 * Supports modifier combinations (Ctrl/Alt/Shift/Meta) and normalizes single-character
 * keys to uppercase to make registrations predictable across layouts.
 *
 * @example
 * const { register, enable, disable } = useKeyboardShortcuts();
 * register('Ctrl+K', () => openSearch());
 *
 * @module composables/useKeyboardShortcuts
 */
export function useKeyboardShortcuts() {
    const shortcuts = ref<Map<string, () => void>>(new Map());
    const enabled = ref(true);

    /**
     * Internal keydown handler that resolves the pressed combination and invokes
     * a registered shortcut handler when present.
     */
    const handleKeyDown = (ev: KeyboardEvent) => {
        if (!enabled.value) return;

        /**
         * Build modifier combination
         */
        const modifiers: string[] = [];
        if (ev.ctrlKey) modifiers.push("Ctrl");
        if (ev.altKey) modifiers.push("Alt");
        if (ev.shiftKey) modifiers.push("Shift");
        if (ev.metaKey) modifiers.push("Meta");

        const key = ev.key.length === 1 ? ev.key.toUpperCase() : ev.key;
        const combination = [...modifiers, key].join("+");

        const handler = shortcuts.value.get(combination);
        if (handler) {
            ev.preventDefault();
            // Handlers are typed synchronous, but several registered ones are
            // actually async (e.g. useResetStorage's handler, registered by HomeContent.vue,
            // which awaits a confirmation dialog that rejects instead of
            // resolving on a re-entrant call, e.g. from OS keyboard
            // auto-repeat while held). Without this, that rejection would
            // surface as an unhandled promise rejection instead of being
            // silently ignored like any other repeated keypress.
            Promise.resolve(handler()).catch((err: unknown) => {
                log("COMPOSABLES useKeyboardShortcuts: shortcut handler rejected", err, "warn");
            });
        }
    };

    /**
     * Registers a new keyboard shortcut.
     *
     * @param combination - String like `"Ctrl+Shift+K"` or `"Alt+X"`.
     * @param handler - Callback invoked when the combination is pressed.
     */
    const register = (combination: string, handler: () => void) => {
        shortcuts.value.set(combination, handler);
    };

    /**
     * Unregisters a previously registered shortcut.
     * @param combination - Key combination to remove.
     */
    const unregister = (combination: string) => {
        shortcuts.value.delete(combination);
    };

    /**
     * Removes all registered shortcuts.
     */
    const clear = () => {
        shortcuts.value.clear();
    };

    /**
     * Disables shortcut handling.
     */
    const disable = () => {
        enabled.value = false;
    };

    /**
     * Enables shortcut handling.
     */
    const enable = () => {
        enabled.value = true;
    };

    onMounted(() => {
        window.addEventListener("keydown", handleKeyDown);
    });

    onUnmounted(() => {
        window.removeEventListener("keydown", handleKeyDown);
    });

    /**
     * @returns {object} The keyboard shortcut API.
     */
    return {
        register,
        unregister,
        clear,
        disable,
        enable,
        shortcuts: computed(() => Array.from(shortcuts.value.keys())),
        enabled
    };
}

log("COMPOSABLES useKeyboardShortcuts");
