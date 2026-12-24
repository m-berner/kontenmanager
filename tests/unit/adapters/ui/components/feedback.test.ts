/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The alert overlay, the confirmation and the undo toast: what their buttons do. */

import {flushPromises, type VueWrapper} from "@vue/test-utils";
import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import en from "@/adapters/ui/_locales/en/gui.json";
import AlertOverlay from "@/adapters/ui/components/AlertOverlay.vue";
import UndoSnackbar from "@/adapters/ui/components/UndoSnackbar.vue";
import {useAlertsStore} from "@/adapters/ui/stores/alerts";
import {useUndoStore} from "@/adapters/ui/stores/undo";
import {createTestAdapters, mountWithApp} from "@test/mount";

let wrapper: VueWrapper;

const button = (match: (_button: HTMLButtonElement) => boolean) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(match);
    if (!found) throw new Error("No such button");
    return found;
};
const click = async (match: (_button: HTMLButtonElement) => boolean) => {
    button(match).click();
    await flushPromises();
};
const withLabel = (label: string) => (b: HTMLButtonElement) => b.getAttribute("aria-label") === label;
const withText = (text: string) => (b: HTMLButtonElement) => b.textContent?.trim() === text;

afterEach(() => {
    wrapper.unmount();
    document.body.innerHTML = "";
});

describe("AlertOverlay", () => {
    it("shows one alert after the other and counts the waiting ones", async () => {
        wrapper = await mountWithApp(AlertOverlay);
        const alerts = useAlertsStore();
        alerts.error("First", "one");
        alerts.info("Second", "two");
        await flushPromises();

        expect(document.body.textContent).toContain("one");
        expect(document.body.textContent).not.toContain("two");
        expect(document.body.textContent).toContain("More pending alerts: 1");

        await click(withLabel(en.components.alertOverlay.close));
        expect(document.body.textContent).toContain("two");
        expect(document.body.textContent).not.toContain("More pending alerts");

        await click(withLabel(en.components.alertOverlay.close));
        expect(alerts.showOverlay).toBe(false);
    });

    it.each([["Delete it", true], ["Keep it", false]])("answers the question with \"%s\"", async (text, answer) => {
        wrapper = await mountWithApp(AlertOverlay);
        const asked = useAlertsStore().confirm("Sure?", "It is gone then.", {
            confirmText: "Delete it", cancelText: "Keep it"
        });
        await flushPromises();
        expect(document.body.textContent).toContain("It is gone then.");

        await click(withText(text));

        await expect(asked).resolves.toBe(answer);
        // The closing animation still shows the question, not empty defaults.
        expect(document.body.textContent).toContain("It is gone then.");
    });
});

describe("UndoSnackbar", () => {
    const setup = async () => {
        const adapters = createTestAdapters();
        wrapper = await mountWithApp(UndoSnackbar, {adapters, inLayout: true});
        return {undo: useUndoStore(), alerts: adapters.alertAdapter};
    };

    it("restores once on Undo and withdraws the offer", async () => {
        const {undo} = await setup();
        const restore = vi.fn().mockResolvedValue(undefined);
        undo.offer("Booking deleted", restore);
        await flushPromises();
        expect(document.body.textContent).toContain("Booking deleted");

        const undoButton = button((b) => b.id === "undo-delete");
        undoButton.click();
        undoButton.click();
        await flushPromises();

        expect(restore).toHaveBeenCalledTimes(1);
        expect(undo.current).toBeNull();
    });

    it("reports a failed restore", async () => {
        const {undo, alerts} = await setup();
        const failure = new Error("id taken");
        undo.offer("Booking deleted", () => Promise.reject(failure));
        await flushPromises();

        await click((b) => b.id === "undo-delete");

        expect(alerts.feedbackError).toHaveBeenCalledWith(
            en.components.undoSnackbar.title, failure, {data: {context: "UNDO"}}
        );
    });

    it("restores nothing when it is closed", async () => {
        const {undo} = await setup();
        const restore = vi.fn();
        undo.offer("Booking deleted", restore);
        await flushPromises();

        await click(withLabel(en.components.undoSnackbar.close));

        expect(undo.current).toBeNull();
        expect(restore).not.toHaveBeenCalled();
    });
});
