/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";

import {hostOfPattern, useHostPermissions} from "@/adapters/ui/composables/useHostPermissions";

const ECB = "https://www.ecb.europa.eu/*";
const ONVISTA = "https://www.onvista.de/*";

function setup(missing: string[], granted = true) {
    const deps = {
        missingHostPermissions: vi.fn().mockResolvedValue(missing),
        requestHostPermissions: vi.fn().mockResolvedValue(granted),
        onGranted: vi.fn()
    };
    return {deps, permissions: useHostPermissions(deps)};
}

describe("hostOfPattern", () => {
    it("reduces an origin pattern to its host", () => {
        expect(hostOfPattern(ECB)).toBe("www.ecb.europa.eu");
        expect(hostOfPattern("https://www.tagesschau.de/wirtschaft/boersenkurse/*")).toBe("www.tagesschau.de");
    });
});

describe("useHostPermissions", () => {
    it("stays hidden when every host permission is granted", async () => {
        const {permissions} = setup([]);
        await permissions.check();
        expect(permissions.visible.value).toBe(false);
    });

    it("names the missing hosts", async () => {
        const {permissions} = setup([ECB, ONVISTA]);
        await permissions.check();
        expect(permissions.visible.value).toBe(true);
        expect(permissions.hosts.value).toBe("www.ecb.europa.eu, www.onvista.de");
    });

    it("requests the missing origins before awaiting anything, so Firefox sees the click", async () => {
        const {deps, permissions} = setup([ECB]);
        await permissions.check();

        const done = permissions.grant();
        // Synchronously, within the same tick as the click.
        expect(deps.requestHostPermissions).toHaveBeenCalledWith([ECB]);
        await done;

        expect(deps.onGranted).toHaveBeenCalledTimes(1);
        expect(permissions.visible.value).toBe(false);
    });

    it("keeps the banner when the user declines", async () => {
        const {deps, permissions} = setup([ECB], false);
        await permissions.check();
        await permissions.grant();

        expect(deps.onGranted).not.toHaveBeenCalled();
        expect(permissions.visible.value).toBe(true);
        expect(permissions.isRequesting.value).toBe(false);
    });

    it("ignores a second click while the prompt is open", async () => {
        const {deps, permissions} = setup([ECB]);
        await permissions.check();
        const first = permissions.grant();
        await permissions.grant();
        await first;
        expect(deps.requestHostPermissions).toHaveBeenCalledTimes(1);
    });

    it("hides once dismissed", async () => {
        const {permissions} = setup([ECB]);
        await permissions.check();
        permissions.dismiss();
        expect(permissions.visible.value).toBe(false);
    });
});
