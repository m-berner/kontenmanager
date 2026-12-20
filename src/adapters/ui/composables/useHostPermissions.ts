/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The app shell's check for host permissions the browser has not granted.
 *
 * Under Manifest V3, Firefox does not grant a host permission that an update
 * adds (the ECB fallback's `www.ecb.europa.eu` was the first case). Every fetch
 * to such a site then fails as a cross-origin request, so the app shows which
 * sites are missing and offers to request them. Kept out of `AppIndex.vue` so it
 * gets ordinary unit tests.
 */

import {computed, ref} from "vue";

import {log} from "@/domain/utils/utils";

export type HostPermissionsDeps = {
    /** The manifest's origin patterns the browser has not granted. */
    missingHostPermissions: () => Promise<string[]>;
    /** Shows the browser's permission prompt; resolves to whether it was granted. */
    requestHostPermissions: (_origins: readonly string[]) => Promise<boolean>;
    /** Called once the user granted them; the app reloads to fetch again. */
    onGranted: () => void;
};

/**
 * The host of an origin pattern, for display: `https://www.ecb.europa.eu/*`
 * becomes `www.ecb.europa.eu`.
 */
export function hostOfPattern(pattern: string): string {
    return pattern.replace(/^[a-z*]+:\/\//, "").replace(/\/.*$/, "");
}

export function useHostPermissions(deps: HostPermissionsDeps) {
    const missing = ref<string[]>([]);
    const dismissed = ref(false);
    const isRequesting = ref(false);

    const visible = computed(() => missing.value.length > 0 && !dismissed.value);
    const hosts = computed(() => missing.value.map(hostOfPattern).join(", "));

    async function check(): Promise<void> {
        missing.value = await deps.missingHostPermissions();
        if (missing.value.length > 0) {
            log("COMPOSABLES useHostPermissions: missing host permissions", missing.value, "warn");
        }
    }

    /**
     * Requests the missing permissions. Must be bound directly to a click: the
     * request is made before anything is awaited, because Firefox accepts it
     * only inside the user input handler.
     */
    async function grant(): Promise<void> {
        if (isRequesting.value || missing.value.length === 0) return;
        isRequesting.value = true;
        const request = deps.requestHostPermissions(missing.value);
        try {
            if (await request) {
                missing.value = [];
                deps.onGranted();
            }
        } finally {
            isRequesting.value = false;
        }
    }

    function dismiss(): void {
        dismissed.value = true;
    }

    return {missing, hosts, visible, isRequesting, check, grant, dismiss};
}
