/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {flushPromises, mount} from "@vue/test-utils";
import {describe, expect, it, vi} from "vitest";
import {defineComponent} from "vue";
import {useKeyboardShortcuts} from "@/adapters/ui/composables/useKeyboardShortcuts";

describe("useKeyboardShortcuts", () => {
    it("register() adds a combination to the tracked shortcuts list", () => {
        const {register, shortcuts} = useKeyboardShortcuts();
        register("Ctrl+K", () => undefined);

        expect(shortcuts.value).toContain("Ctrl+K");
    });

    it("unregister() removes a previously registered combination", () => {
        const {register, unregister, shortcuts} = useKeyboardShortcuts();
        register("Ctrl+K", () => undefined);

        unregister("Ctrl+K");

        expect(shortcuts.value).not.toContain("Ctrl+K");
    });

    it("clear() removes all registered combinations", () => {
        const {register, clear, shortcuts} = useKeyboardShortcuts();
        register("Ctrl+K", () => undefined);
        register("Alt+X", () => undefined);

        clear();

        expect(shortcuts.value).toEqual([]);
    });

    it("starts enabled", () => {
        const {enabled} = useKeyboardShortcuts();
        expect(enabled.value).toBe(true);
    });

    it("disable()/enable() toggle the enabled flag", () => {
        const {disable, enable, enabled} = useKeyboardShortcuts();

        disable();
        expect(enabled.value).toBe(false);

        enable();
        expect(enabled.value).toBe(true);
    });

    it("each call returns an independent shortcut registry", () => {
        const first = useKeyboardShortcuts();
        const second = useKeyboardShortcuts();

        first.register("Ctrl+K", () => undefined);

        expect(first.shortcuts.value).toContain("Ctrl+K");
        expect(second.shortcuts.value).not.toContain("Ctrl+K");
    });
});

describe("useKeyboardShortcuts: key presses", () => {
    function mountShortcuts() {
        let api!: ReturnType<typeof useKeyboardShortcuts>;
        const wrapper = mount(defineComponent({
            setup() {
                api = useKeyboardShortcuts();
                return () => null;
            }
        }));
        return {wrapper, api};
    }

    const press = (key: string, modifiers: KeyboardEventInit = {}) => {
        const event = new KeyboardEvent("keydown", {key, cancelable: true, ...modifiers});
        window.dispatchEvent(event);
        return event;
    };

    it("runs the handler of the pressed combination instead of the browser's own action", () => {
        const {wrapper, api} = mountShortcuts();
        const handler = vi.fn();
        api.register("Ctrl+Alt+R", handler);

        const event = press("r", {ctrlKey: true, altKey: true});

        expect(handler).toHaveBeenCalledTimes(1);
        expect(event.defaultPrevented).toBe(true);
        wrapper.unmount();
    });

    it("ignores the key with other modifiers and leaves it to the browser", () => {
        const {wrapper, api} = mountShortcuts();
        const handler = vi.fn();
        api.register("Ctrl+R", handler);

        const events = [press("r"), press("r", {ctrlKey: true, shiftKey: true}), press("r", {metaKey: true})];

        expect(handler).not.toHaveBeenCalled();
        expect(events.some((event) => event.defaultPrevented)).toBe(false);
        wrapper.unmount();
    });

    it("does nothing while disabled or after the component is gone", () => {
        const {wrapper, api} = mountShortcuts();
        const handler = vi.fn();
        api.register("Escape", handler);

        api.disable();
        press("Escape");
        api.enable();
        wrapper.unmount();
        press("Escape");

        expect(handler).not.toHaveBeenCalled();
    });

    // A held key repeats, and a second confirmation dialog rejects.
    it("swallows a rejected handler", async () => {
        const {wrapper, api} = mountShortcuts();
        const unhandled = vi.fn();
        process.on("unhandledRejection", unhandled);
        api.register("Escape", () => Promise.reject(new Error("already open")) as unknown as void);

        press("Escape");
        await flushPromises();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(unhandled).not.toHaveBeenCalled();
        process.off("unhandledRejection", unhandled);
        wrapper.unmount();
    });
});
