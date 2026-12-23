/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The build line on the options page (I10). */

import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import BuildInfo from "@/adapters/ui/components/BuildInfo.vue";
import {createTestAdapters, mountWithApp} from "@test/mount";

async function shown(build: Partial<typeof __BUILD_INFO__>): Promise<string> {
    vi.stubGlobal("__BUILD_INFO__", {time: "2026-06-15T12:30:00.000Z", commit: "a70349e", modified: false, ...build});
    const wrapper = await mountWithApp(BuildInfo, {
        adapters: createTestAdapters({
            browserAdapter: {
                getMessage: (key: string) => key,
                getUserLocale: () => "en-US",
                manifest: () => ({version: "2026.810"})
            }
        })
    });
    const text = wrapper.find("#build-info").text().replace(/\s+/g, " ");
    wrapper.unmount();
    return text;
}

describe("BuildInfo", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("shows version, local build time and commit", async () => {
        const local = new Date("2026-06-15T12:30:00.000Z")
            .toLocaleString("en-US", {dateStyle: "medium", timeStyle: "short"}).replace(/\s+/g, " ");
        expect(await shown({})).toBe(`Version 2026.810, built ${local} · commit a70349e`);
    });

    it("says when the build contains uncommitted changes", async () => {
        expect(await shown({modified: true})).toContain("commit a70349e (with uncommitted changes)");
    });

    it("leaves the commit out when built without git", async () => {
        expect(await shown({commit: ""})).not.toContain("commit");
    });
});
