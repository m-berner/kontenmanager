/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * State of a currently visible alert/notification.
 *
 * `type` inlines the four kinds the UI actually renders — the same four
 * `AlertOverlay` looks up an icon alias for (`$error`/`$warning`/`$success`/
 * `$info`) and the same four `alertAdapter.ALERT_INFO.DURATIONS` is keyed on.
 */
export interface VisibleAlertData {
    /** Alert identifier. */
    id: number;
    /** Type/Severity of the alert. */
    type: "error" | "success" | "warning" | "info" | undefined;
    /** Title of the alert. */
    title: string;
    /** Detailed message. */
    message: string;
}
