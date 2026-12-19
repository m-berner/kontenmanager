/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {ref} from "vue";

import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS, serializeError} from "@/domain/errors";
import type {FormContract, FormValidateResultType} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import type {BrowserAdapter} from "@/adapters/driven/types";

type ShowSystemNotificationFn = (
    _mod: string,
    _messageOrError: string | string[] | Error | unknown
) => Promise<number | void>;

/**
 * Provides utility functions for managing dialog guards, including connection checks, form validation,
 * loading state management, and centralized error handling for dialog interactions.
 *
 * @param translate - Optional translation function to resolve localized messages. If not provided,
 *                    falls back to the default message resolver.
 * @returns An object containing utility methods and state references:
 *         - `isLoading`: A reactive boolean indicating whether any operation is currently loading.
 *         - `loadingOperations`: A reactive set tracking active operation identifiers.
 *         - `ensureConnected`: Ensures the database is connected, with error notifications if disconnected.
 *         - `validateForm`: Validates a Vuetify form instance and returns the validation result.
 *         - `withLoading`: Executes an async operation while managing its loading state.
 *         - `withRetry`: Executes an async operation with configurable automatic retry logic.
 *         - `submitGuard`: Encapsulates a "save flow" for dialogs with validation, connection check,
 *                        loading state, and consistent error handling.
 */
type DialogGuardsDeps = {
    alertAdapter: {
        feedbackInfo?: (
            _title: string,
            _msg: unknown,
            _options?: unknown
        ) => Promise<unknown> | unknown;
        feedbackWarning?: (
            _title: string,
            _msg: unknown,
            _options?: unknown
        ) => Promise<unknown> | unknown;
        feedbackConfirm?: (
            _title: string,
            _msg: unknown,
            _options?: unknown
        ) => Promise<unknown> | unknown;
        feedbackError: (
            _title: string,
            _msg: unknown,
            _options: unknown
        ) => Promise<unknown> | unknown;
    };
    browserAdapter: Pick<BrowserAdapter, "getMessage">;
    taskAdapter: {
        withRetry: <T>(
            operation: () => Promise<T>,
            options?: {
                maxRetries?: number;
                delay?: number;
                onRetry?: (_attempt: number, _error: Error) => void;
            }
        ) => Promise<T>;
        ensureConnected: (_isConnected: boolean, _errorMessage?: string) => void;
    };
};

export function useDialogGuards(
    translate?: (_key: string) => string,
    deps?: DialogGuardsDeps
) {
    const {alertAdapter, browserAdapter, taskAdapter} = deps ?? useAdapters();

    /** Global loading flag for the dialog. */
    const isLoading = ref<boolean>(false);
    /** Set of active operation identifiers. */
    const loadingOperations = ref<Set<string>>(new Set());
    /** Counter for generating unique operation IDs. */
    let operationCounter = 0;
    /**
     * Resolves the message for a given key by attempting to retrieve a translated version
     * if translation is enabled. If no translation is available or the translation matches
     * the key, the default message from the browser service is returned.
     *
     * @param key - The key identifying the message to be resolved.
     * @returns The resolved message, either translated or the default message from the browser service.
     */
    const resolveMessage = (key: Parameters<BrowserAdapter["getMessage"]>[0]): string => {
        if (!translate) {
            return browserAdapter.getMessage(key);
        }
        const translated = translate(key);
        return translated && translated !== key ? translated : browserAdapter.getMessage(key);
    };

    /**
     * Ensures that the database is connected before proceeding.
     * Shows a notification if not connected.
     *
     * @param isConnected - Current connection status.
     * @param showSystemNotification - Function to present user information consistently across the app.
     * @param errorMessage - Optional detail line shown below the localized
     *        "connection failed" headline. Every dialog passes a translated one;
     *        there is deliberately no hardcoded English default here.
     * @returns A promise resolving to true if connected.
     */
    async function ensureConnected(
        isConnected: boolean,
        showSystemNotification: ShowSystemNotificationFn,
        errorMessage?: string
    ): Promise<boolean> {
        try {
            taskAdapter.ensureConnected(isConnected, errorMessage);
            return true;
        } catch (err) {
            log(
                "COMPOSABLES useDialogGuards: ensureConnected",
                {error: serializeError(err)},
                "warn"
            );
            // The first argument is shown to the user as the title (every dialog
            // passes alertAdapter.feedbackInfo here, so it is the alert's title),
            // so it must be user-facing text: it used to be the internal module
            // name "Composables useDialogGuards", shown verbatim.
            await showSystemNotification(
                resolveMessage("xx_db_connection_err"),
                errorMessage ? [errorMessage] : []
            );
            return false;
        }
    }

    /**
     * Executes an async operation while managing the loading state.
     * Tracks concurrent operations using unique IDs.
     *
     * @param operation - The async function to execute.
     * @param operationId - Optional identifier for the operation.
     * @returns A promise resolving to the operation result.
     */
    async function withLoading<T>(
        operation: () => Promise<T>,
        operationId?: string
    ): Promise<T> {
        const id = operationId || `op-${++operationCounter}`;
        isLoading.value = true;
        loadingOperations.value.add(id);

        try {
            return await operation();
        } finally {
            loadingOperations.value.delete(id);
            isLoading.value = loadingOperations.value.size > 0;
        }
    }

    /**
     * Triggers validation on a Vuetify form and returns detailed results.
     *
     * @param form - The Vuetify form instance (NOT a `Ref` - see the note on
     *               `submitGuard`'s `formRef` option for why).
     * @returns Validation status and any error messages.
     */
    async function validateForm(
        form: FormContract | null
    ): Promise<FormValidateResultType> {
        try {
            if (form === null) {
                return {valid: false, errors: ["System error"]};
            }
            return await form.validate();
        } catch (err) {
            throw appError(
                ERROR_DEFINITIONS.USE_DIALOG_GUARDS.A.CODE,
                ERROR_CATEGORY.VALIDATION,
                true,
                {originalError: serializeError(err)}
            );
        }
    }

    /**
     * Executes an async operation with automatic retries on failure.
     *
     * @param operation - The async function to retry.
     * @param options - Configuration for max retries, delay, and retry callback.
     * @returns A promise resolving to the operation result.
     * @throws AppError if all retries fail.
     */
    async function withRetry<T>(
        operation: () => Promise<T>,
        options: {
            maxRetries?: number;
            delay?: number;
            onRetry?: (_attempt: number, _error: Error) => void;
        } = {}
    ): Promise<T> {
        return taskAdapter.withRetry(operation, options);
    }

    /**
     * Centralized "save flow" for dialogs.
     * Encapsulates validation, connection check, loading state, and consistent error handling.
     *
     * @param options - Configuration for the submit operation.
     */
    async function submitGuard(options: {
        // NOT a `Ref<FormContract | null>` despite every caller passing
        // `baseDialogRef.value?.formRef` (which *looks* like it should be
        // one, since BaseDialogForm.vue's own `formRef` is declared as
        // `ref<FormContract | null>(null)`). Vue's `defineExpose` unwraps
        // top-level refs for the parent (`getExposeProxy` wraps the exposed
        // object in `proxyRefs`), so what a parent actually receives via its
        // template ref is the *already-unwrapped* `FormContract | null`
        // value, not a `Ref`. Typing this as a `Ref` was silently wrong:
        // `formRef.value` on the real runtime value is always `undefined`
        // (no such property), so the `if (formRef && formRef.value)` guard
        // below was always false and validation never ran for any dialog.
        formRef?: FormContract | null;
        /**
         * Declares that this dialog has no form to validate.
         *
         * Required for the dialogs that genuinely have none — a file picker, two
         * confirmations, a selector — because the gate below is otherwise
         * fail-closed. It used to be inferred from `formRef` being falsy, and
         * that inference is the problem: 5 of the 13 dialogs calling
         * `submitGuard` pass no `formRef` at all, so the "skip validation"
         * branch was not defensive. It ran routinely and deliberately — which
         * made an *accidental* `undefined` indistinguishable from an intended
         * omission. Every caller passes `baseDialogRef.value?.formRef`, an
         * optional chain that yields `undefined` whenever the template ref is
         * not populated, so one unmounted component silently turned a validated
         * save into an unvalidated one, with no warning, no log and no
         * type-level difference.
         *
         * That is not hypothetical for this parameter. The comment above records
         * that it already caused a silent whole-app validation failure once
         * (round 33): typed as a `Ref`, `formRef.value` was always `undefined`,
         * so no dialog validated anything. The type was corrected; the fail-open
         * `if` was kept.
         */
        skipValidation?: boolean;
        isConnected?: boolean;
        connectionErrorMessage?: string;
        showSystemNotification: ShowSystemNotificationFn;
        operation: () => Promise<void>;
        onFinally?: () => void;
        errorContext?: string;
        errorTitle?: string;
    }): Promise<void> {
        const {
            formRef,
            skipValidation = false,
            isConnected,
            connectionErrorMessage,
            showSystemNotification,
            operation,
            onFinally,
            errorContext,
            errorTitle
        } = options;

        // Belt-and-suspenders reentrancy guard: the OK button's
        // `:disabled="isLoading"` is what normally blocks a second call, but
        // that only helps if a caller actually wires that binding up. Guard
        // here too so `submitGuard` itself can never run two flows at once
        // regardless of the UI.
        if (isLoading.value) return;

        // `withLoading` must wrap the *entire* flow, not just `operation`:
        // it sets `isLoading` synchronously before its first await, which is
        // what the OK button's `:disabled="isLoading"` binding relies on to
        // block a second click. Scoping it to only `operation` (as before)
        // left the button enabled for the full duration of `validateForm`/
        // `ensureConnected` - both genuinely async - so a rapid double-click
        // could pass validation twice and run `operation` twice concurrently
        // (e.g. creating a duplicate account/booking/stock from one click).
        await withLoading(async () => {
            // Fail closed: unless the caller has *declared* it has no form,
            // `validateForm(formRef ?? null)` runs — and its `form === null`
            // branch, which treats a missing form as invalid, does its job. That
            // branch was previously unreachable from its only caller: two
            // functions in the same file disagreed about what a missing form
            // means, and the live path took the permissive answer. Absence of a
            // form is now "could not validate", not "nothing to validate".
            if (!skipValidation) {
                const validation = await validateForm(formRef ?? null);
                if (!validation.valid) {
                    // Returning silently here made a failed validation
                    // indistinguishable from a dead OK button: the offending
                    // field renders its own error, but that is invisible if it
                    // is scrolled out of view or if the user believes the value
                    // is fine. That is exactly how the count-field bug
                    // (validationAdapter.countRules rejecting every typed share
                    // count) presented — "clicking OK does nothing" — which is
                    // why it survived undiagnosed.
                    //
                    // Deliberately not rendering validation.errors: the declared
                    // FormValidateResultType says `string[]`, but Vuetify's real
                    // VForm.validate() resolves ValidationResult objects
                    // ({id, errorMessages}), so printing them would show
                    // "[object Object]". A generic prompt is honest at both
                    // call sites (Vuetify forms and validateForm's own
                    // null-form fallback).
                    // rateLimitMs: 0 — the title and message here are fixed
                    // strings, so the alert adapter's default 1500 ms window
                    // (keyed on kind|title|message) suppressed the warning on a
                    // second OK click against a still-invalid form. That is the
                    // precise symptom this branch exists to prevent: a silent
                    // return that makes a failed validation look like a dead
                    // button. Re-showing it on every click is the point.
                    await alertAdapter.feedbackWarning?.(
                        errorTitle ?? "",
                        resolveMessage("xx_form_invalid"),
                        {rateLimitMs: 0}
                    );
                    return;
                }
            }

            if (isConnected !== undefined) {
                if (
                    !(await ensureConnected(
                        isConnected,
                        showSystemNotification,
                        connectionErrorMessage
                    ))
                )
                    return;
            }

            try {
                await operation();
            } catch (err) {
                await alertAdapter.feedbackError(errorTitle ?? "", err, {data: errorContext ?? ""});
            } finally {
                onFinally?.();
            }
        });
    }

    return {
        isLoading,
        loadingOperations,
        ensureConnected,
        validateForm,
        withLoading,
        withRetry,
        submitGuard
    };
}

log("COMPOSABLES useDialogGuards");
