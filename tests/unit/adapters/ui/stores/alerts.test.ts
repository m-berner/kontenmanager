/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {setActiveTestPinia} from "@test/pinia";
import {useAlertsStore} from "@/adapters/ui/stores/alerts";
import {ERROR_DEFINITIONS} from "@/domain/errors";
import * as DomainUtils from "@/domain/utils/utils";

// Mock DomainUtils to keep test output clean and assert on warnings/errors if needed
vi.mock("@/domain/utils/utils", () => ({
    log: vi.fn(),
    utcDate: vi.fn(),
    isoDate: vi.fn(),
    toNumber: vi.fn()
}));

describe("Alert Store", () => {
    beforeEach(() => {
        setActiveTestPinia();
        vi.useFakeTimers();
    });

    it("showAlert should enqueue and set current alert", () => {
        const store = useAlertsStore();

        const id = store.showAlert(
            "success",
            "Saved",
            "Your changes were saved",
            null
        );

        expect(id).toBeGreaterThan(0);
        expect(store.showOverlay).toBe(true);
        expect(store.alertTitle).toBe("Saved");
        expect(store.alertMessage).toBe("Your changes were saved");
        expect(store.alertType).toBe("success");
        expect(store.pendingCount).toBe(0);
    });

    it("does not queue a second copy of an identical alert that stays until closed", () => {
        const store = useAlertsStore();

        store.showAlert("info", "Other", "first in line", null);
        const firstId = store.showAlert("warning", "Quotes", "ACME failed", null);
        const repeatId = store.showAlert("warning", "Quotes", "ACME failed", null);

        expect(repeatId).toBe(firstId);
        expect(store.pendingCount).toBe(1);

        // A different message is still a separate alert.
        store.showAlert("warning", "Quotes", "OTHER failed", null);
        expect(store.pendingCount).toBe(2);
    });

    it("still queues every repeat of an alert that dismisses itself", () => {
        const store = useAlertsStore();

        const firstId = store.showAlert("success", "Saved", "ok", 1000);
        const repeatId = store.showAlert("success", "Saved", "ok", 1000);

        expect(repeatId).not.toBe(firstId);
        expect(store.pendingCount).toBe(1);
    });

    it("auto-dismiss should advance the queue", () => {
        const store = useAlertsStore();

        const firstId = store.showAlert("info", "A1", "m1", 1000);
        store.showAlert("info", "A2", "m2", null);

        // First becomes current
        expect(store.alertTitle).toBe("A1");
        expect(store.pendingCount).toBe(1);

        // Fast-forward timers to trigger auto-dismiss
        vi.advanceTimersByTime(1000);

        // After dismissal, second becomes current
        expect(store.alertTitle).toBe("A2");
        expect(store.pendingCount).toBe(0);

        // Dismissing an already-dismissed ID should not throw and produce a warning
        expect(() => store.dismissAlert(firstId)).not.toThrow();
    });

    it("a queued alert's auto-dismiss timer starts only once it becomes current", () => {
        const store = useAlertsStore();

        const firstId = store.showAlert("info", "A1", "m1", 5000);
        const secondId = store.showAlert("info", "A2", "m2", 1000);

        // A1 is shown immediately; A2 is still queued behind it.
        expect(store.alertTitle).toBe("A1");

        // A2's 1000ms duration must not be counted from when it was queued —
        // if it were, it would already be eligible for dismissal here, before
        // ever being shown.
        vi.advanceTimersByTime(1000);
        expect(store.alertTitle).toBe("A1");
        expect(store.pendingCount).toBe(1);

        // A1 dismisses after its own 5000ms, promoting A2 to current — only
        // now should A2's own timer start.
        vi.advanceTimersByTime(4000);
        expect(store.alertTitle).toBe("A2");

        vi.advanceTimersByTime(999);
        expect(store.alertTitle).toBe("A2");

        vi.advanceTimersByTime(1);
        expect(store.showOverlay).toBe(false);

        expect(() => store.dismissAlert(firstId)).not.toThrow();
        expect(() => store.dismissAlert(secondId)).not.toThrow();
    });

    it("dismissAlert should handle undefined and missing IDs gracefully", () => {
        const store = useAlertsStore();

        // Undefined ID
        store.dismissAlert(undefined);
        expect(DomainUtils.log).toHaveBeenCalled();

        // Missing ID
        store.dismissAlert(9999);
        expect(DomainUtils.log).toHaveBeenCalled();
    });

    it("confirm should resolve/reject and toggle dialog visibility", async () => {
        const store = useAlertsStore();

        const promise = store.confirm("Delete", "Are you sure?", {
            confirmText: "Yes",
            cancelText: "No",
            type: "warning"
        });

        // Dialog should be visible
        expect(store.showConfirmation).toBe(true);

        // Confirm action
        store.handleConfirm();
        await expect(promise).resolves.toBe(true);

        // Dialog hidden after resolve
        expect(store.showConfirmation).toBe(false);

        // Trigger another and cancel
        const promise2 = store.confirm("Delete", "Are you sure?");
        expect(store.showConfirmation).toBe(true);
        store.handleCancel();
        await expect(promise2).resolves.toBe(false);
        expect(store.showConfirmation).toBe(false);
    });

    it("clearAll should cancel timeouts and reset state", () => {
        const store = useAlertsStore();

        store.showAlert("info", "T1", "M1", 5000);
        store.showAlert("warning", "T2", "M2", null);

        expect(store.showOverlay).toBe(true);
        expect(store.pendingCount).toBe(1);

        store.clearAll();

        // After clear, no overlay or confirmation dialog
        expect(store.showOverlay).toBe(false);
        expect(store.pendingCount).toBe(0);
        expect(store.showConfirmation).toBe(false);
    });

    it("rejects a second confirmation and leaves the first one open", async () => {
        const store = useAlertsStore();
        const first = store.confirm("Delete", "Sure?");

        await expect(store.confirm("Import", "Sure?"))
            .rejects.toMatchObject({code: ERROR_DEFINITIONS.STORES.ALERTS.A.CODE});

        expect(store.confirmationDialog.title).toBe("Delete");
        store.handleConfirm();
        await expect(first).resolves.toBe(true);
    });

    it("clearAll answers an open confirmation with no, so its caller does not wait forever", async () => {
        const store = useAlertsStore();
        const answer = store.confirm("Delete", "Sure?");

        store.clearAll();

        await expect(answer).resolves.toBe(false);
        expect(store.showConfirmation).toBe(false);
    });

    it.each(["success", "error", "warning", "info"] as const)("%s() shows an alert of that type", (type) => {
        const store = useAlertsStore();
        store[type]("T", "M");
        expect(store.currentAlert).toMatchObject({type, title: "T", message: "M"});
    });
});
