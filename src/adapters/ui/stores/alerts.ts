/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {defineStore} from "pinia";
import {computed, ref} from "vue";

import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import type {ConfirmationDialogData, VisibleAlertData} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {getStoreTranslate} from "@/adapters/ui/stores/deps";

type VisualAlertType = "error" | "success" | "warning" | "info";

/** Resolves the translated default confirm/cancel labels, falling back to English if i18n isn't wired yet. */
function defaultConfirmText(): string {
    const t = getStoreTranslate();
    return t ? t("stores.alerts.confirmText") : "Confirm";
}

function defaultCancelText(): string {
    const t = getStoreTranslate();
    return t ? t("stores.alerts.cancelText") : "Cancel";
}

function createDefaultAlert(): VisibleAlertData {
    return {
        id: -1,
        type: undefined,
        title: "",
        message: ""
    };
}

function createDefaultConfirmation(): ConfirmationDialogData {
    return {
        id: -1,
        title: "",
        message: "",
        confirmText: defaultConfirmText(),
        cancelText: defaultCancelText(),
        type: "warning",
        resolve: () => {
        },
        reject: () => {
        }
    };
}

/**
 * Counter for generating unique alert IDs.
 * Using a counter instead of Date.now() + Math.random() prevents ID collisions.
 */
let alertIdCounter = 0;

/**
 * Generates a unique ID for alerts and confirmation dialogs.
 *
 * @returns Unique incrementing ID
 */
function generateUniqueId(): number {
    return ++alertIdCounter;
}

/**
 * Pinia store managing global application alerts and confirmation dialogs.
 * Supports queued alerts with optional auto-dismiss functionality.
 *
 * @module stores/alerts
 * @returns Reactive and non-reactive alert state, computed aggregations,
 * and methods to mutate and enrich alerts.
 */
export const useAlertsStore = defineStore("alerts", () => {
    /** Queue of all pending alerts. */
    const alertQueue = ref<VisibleAlertData[]>([]);
    /** The alert currently being displayed. */
    const currentAlert = ref<VisibleAlertData>(createDefaultAlert());
    /** The active confirmation dialog configuration. */
    const confirmationDialog = ref<ConfirmationDialogData>(
        createDefaultConfirmation()
    );
    /** Active auto-dismiss timeouts mapped by alert ID. */
    const timeouts = ref<Map<number, ReturnType<typeof setTimeout>>>(new Map());
    /** Auto-dismiss durations for queued alerts, applied once each becomes the current alert. */
    const pendingDurations = ref<Map<number, number>>(new Map());
    /** Number of alerts waiting in the queue. */
    const pendingCount = computed(() => Math.max(0, alertQueue.value.length - 1));
    /** Whether the alert overlay should be visible. */
    const showOverlay = computed(() => currentAlert.value.id > -1);
    /** Whether the confirmation dialog should be visible. */
    const showConfirmation = computed(() => confirmationDialog.value.id > -1);
    /** Current alert severity type. */
    const alertType = computed(() => currentAlert.value?.type || "info");
    /** Current alert title. */
    const alertTitle = computed(() => currentAlert.value?.title || "");
    /** Current alert message content. */
    const alertMessage = computed(() => currentAlert.value?.message || "");

    /**
     * Resets the confirmation dialog to its default state by assigning a new default confirmation object.
     *
     * @returns This method does not return a value.
     */
    function resetConfirmationDialog(): void {
        confirmationDialog.value = createDefaultConfirmation();
    }

    /**
     * Clears a specific timeout and removes it from the timeout map.
     *
     * @param id - Alert ID associated with the timeout.
     */
    function clearAlertTimeout(id: number): void {
        const timeoutId = timeouts.value.get(id);
        if (timeoutId !== undefined) {
            clearTimeout(timeoutId);
            timeouts.value.delete(id);
        }
    }

    /**
     * Displays a new alert with optional auto-dismiss.
     *
     * @param type - Alert severity type.
     * @param title - Alert title.
     * @param message - Alert message content.
     * @param duration - Optional auto-dismiss duration in milliseconds.
     * @returns Unique alert ID.
     */
    function showAlert(
        type: VisualAlertType | undefined,
        title: string,
        message: string,
        duration: number | null = null
    ): number {
        // A repeat of an alert that is already queued and stays until the
        // user closes it adds nothing but another copy to close. Without this,
        // a quote that keeps failing queued one more identical sticky alert on
        // every page reload (paging, re-sort, FX refresh), since the adapter's
        // rate limit only blocks repeats within ~1.5 s. Alerts that dismiss
        // themselves are still queued every time, so a repeated "saved" keeps
        // its full display time.
        const sticky = alertQueue.value.find((queued) =>
            queued.type === type &&
            queued.title === title &&
            queued.message === message &&
            !pendingDurations.value.has(queued.id) &&
            !timeouts.value.has(queued.id)
        );
        if (sticky !== undefined) {
            return sticky.id;
        }

        const id = generateUniqueId();
        const alert: VisibleAlertData = {id, type, title, message};

        alertQueue.value.push(alert);

        // Remember the requested auto-dismiss duration; it's only applied
        // once this alert actually becomes the displayed one (see showNext),
        // so a queued alert's timer can't expire before it's ever shown.
        if (duration !== null && duration > 0) {
            pendingDurations.value.set(id, duration);
        }

        // Show immediately if no alert is currently displayed
        if (currentAlert.value.id === -1) {
            showNext();
        }

        return id;
    }

    /**
     * Starts the auto-dismiss timer for an alert that just became current,
     * using the duration it was queued with (if any).
     *
     * @param id - Alert ID that just became the current alert.
     */
    function startAutoDismissTimer(id: number): void {
        const duration = pendingDurations.value.get(id);
        if (duration === undefined) return;
        pendingDurations.value.delete(id);

        const timeoutId = setTimeout(() => {
            dismissAlert(id);
        }, duration);
        timeouts.value.set(id, timeoutId);
    }

    /**
     * Shows the next alert in the queue.
     * Sets currentAlert to the first queued or resets to default if the queue is empty.
     */
    function showNext(): void {
        if (alertQueue.value.length > 0) {
            const next = alertQueue.value[0];
            currentAlert.value = {...next};
            startAutoDismissTimer(next.id);
        } else {
            currentAlert.value = createDefaultAlert();
        }
    }

    /**
     * Dismisses a specific alert by ID.
     * Clears associated timeout and shows the next alert if the dismissed alert was currently displayed.
     *
     * @param id - Alert ID to dismiss.
     */
    function dismissAlert(id: number | undefined): void {
        if (id === undefined) {
            log(
                "STORES alert: Attempted to dismiss alert with undefined ID",
                null,
                "warn"
            );
            return;
        }

        const index = alertQueue.value.findIndex((alert) => alert.id === id);

        if (index === -1) {
            log("STORES alert: Alert not found for dismissal", id, "warn");
            return;
        }

        // Clear any pending timeout/duration for this alert
        clearAlertTimeout(id);
        pendingDurations.value.delete(id);

        const wasCurrentAlert = index === 0;
        alertQueue.value.splice(index, 1);

        // If the dismissed alert was currently displayed, show the next one
        if (wasCurrentAlert) {
            showNext();
        }
    }

    /**
     * Convenience method for a success alert.
     *
     * @param title - Alert title.
     * @param message - Alert message.
     * @param duration - Auto-dismiss duration.
     * @returns Alert ID.
     */
    function success(
        title: string,
        message: string,
        duration: number | null = null
    ): number {
        return showAlert("success", title, message, duration);
    }

    /**
     * Convenience method for an error alert.
     *
     * @param title - Alert title.
     * @param message - Alert message.
     * @param duration - Auto-dismiss duration.
     * @returns Alert ID.
     */
    function error(
        title: string,
        message: string,
        duration: number | null = null
    ): number {
        return showAlert("error", title, message, duration);
    }

    /**
     * Convenience method for a warning alert.
     *
     * @param title - Alert title.
     * @param message - Alert message.
     * @param duration - Auto-dismiss duration.
     * @returns Alert ID.
     */
    function warning(
        title: string,
        message: string,
        duration: number | null = null
    ): number {
        return showAlert("warning", title, message, duration);
    }

    /**
     * Convenience method for an info alert.
     *
     * @param title - Alert title.
     * @param message - Alert message.
     * @param duration - Auto-dismiss duration.
     * @returns Alert ID.
     */
    function info(
        title: string,
        message: string,
        duration: number | null = null
    ): number {
        return showAlert("info", title, message, duration);
    }

    /**
     * Shows a confirmation dialog and returns a promise.
     *
     * @param title - Dialog title.
     * @param message - Dialog message.
     * @param options - Custom text for confirm/cancel buttons and type.
     * @returns Promise that resolves to true on confirmation, false on cancel.
     */
    function confirm(
        title: string,
        message: string,
        options?: {
            confirmText?: string;
            cancelText?: string;
            type?: "error" | "success" | "warning" | "info";
        }
    ): Promise<boolean> {
        return new Promise((resolve, reject) => {
            // Check if a confirmation dialog is already active
            if (confirmationDialog.value.id > -1) {
                log(
                    "STORES alert: Confirmation dialog is already active",
                    null,
                    "warn"
                );
                reject(
                    appError(
                        ERROR_DEFINITIONS.STORES.ALERTS.A.CODE,
                        ERROR_CATEGORY.STORE,
                        true,
                        {activeDialogId: confirmationDialog.value.id}
                    )
                );
                return;
            }

            const id = generateUniqueId();
            confirmationDialog.value = {
                id,
                title,
                message,
                confirmText: options?.confirmText || defaultConfirmText(),
                cancelText: options?.cancelText || defaultCancelText(),
                type: options?.type || "warning",
                resolve: () => {
                    resetConfirmationDialog();
                    resolve(true);
                },
                reject: () => {
                    resetConfirmationDialog();
                    resolve(false);
                }
            };
        });
    }

    /**
     * Handles the confirmation button click in the confirmation dialog.
     */
    function handleConfirm(): void {
        if (confirmationDialog.value.id > -1 && confirmationDialog.value.resolve) {
            try {
                confirmationDialog.value.resolve();
            } catch (err) {
                log("STORES alert: Error in the confirmation handler", err, "error");
                resetConfirmationDialog();
            }
        }
    }

    /**
     * Handles the cancel button click in the confirmation dialog.
     */
    function handleCancel(): void {
        if (confirmationDialog.value.id > -1 && confirmationDialog.value.reject) {
            try {
                confirmationDialog.value.reject();
            } catch (err) {
                log("STORES alert: Error in the cancel handler", err, "error");
                resetConfirmationDialog();
            }
        }
    }

    /**
     * Clears all alerts and confirmation dialogs.
     * Cancels all pending timeouts and resets the state to defaults.
     */
    function clearAll(): void {
        // Clear all pending timeouts
        timeouts.value.forEach((timeoutId) => {
            clearTimeout(timeoutId);
        });
        timeouts.value.clear();
        pendingDurations.value.clear();

        // Clear alerts
        alertQueue.value = [];
        currentAlert.value = createDefaultAlert();

        // Cancel confirmation dialog if active
        if (confirmationDialog.value.id > -1 && confirmationDialog.value.reject) {
            try {
                confirmationDialog.value.reject();
            } catch (err) {
                log(
                    "STORES alert: Error clearing confirmation dialog",
                    err,
                    "warn"
                );
            }
        }
        resetConfirmationDialog();
    }

    /**
     * Cleanup function to be called when the store is no longer needed.
     * Clears all timeouts to prevent memory leaks.
     */
    function cleanup(): void {
        clearAll();
    }

    return {
        currentAlert,
        confirmationDialog,
        pendingCount,
        showOverlay,
        showConfirmation,
        alertType,
        alertTitle,
        alertMessage,
        showAlert,
        dismissAlert,
        success,
        error,
        warning,
        info,
        confirm,
        handleConfirm,
        handleCancel,
        clearAll,
        cleanup
    };
});

log("STORES alerts");
