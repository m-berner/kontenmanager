/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The help and privacy pages' sections: lists, text, translation keys and icons. */

import {afterEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import en from "@/adapters/ui/_locales/en/gui.json";
import ContentCard from "@/adapters/ui/components/ContentCard.vue";
import HelpContent from "@/adapters/ui/views/HelpContent.vue";
import PrivacyContent from "@/adapters/ui/views/PrivacyContent.vue";
import {mountWithApp} from "@test/mount";

const mountCard = (data: Array<Record<string, unknown>>) =>
    mountWithApp(ContentCard, {props: {title: "Title", data}});

afterEach(() => {
    document.body.innerHTML = "";
});

describe("ContentCard", () => {
    it("shows an array as a list and a string as text", async () => {
        const wrapper = await mountCard([
            {subTitle: "Steps", content: ["one", "two"], icon: ""},
            {subTitle: "Note", content: "Plain text. With a dot.", icon: ""}
        ]);

        expect(wrapper.findAll("li").map((item) => item.text())).toEqual(["one", "two"]);
        expect(wrapper.findAll(".v-card-text")[1].text()).toBe("Plain text. With a dot.");
        wrapper.unmount();
    });

    it("translates a key, also one that stands for a list", async () => {
        const wrapper = await mountCard([
            {subTitle: "views.helpContent.title", content: "views.appIndex.retry", icon: ""},
            {subTitle: "List", content: "views.helpContent.paragraphs.1.content", icon: ""}
        ]);

        expect(wrapper.findAll(".v-card-title")[1].text()).toBe(en.views.helpContent.title);
        expect(wrapper.findAll(".v-card-text")[0].text()).toBe(en.views.appIndex.retry);
        expect(wrapper.findAll("li").map((item) => item.text()))
            .toEqual(en.views.helpContent.paragraphs[1].content);
        wrapper.unmount();
    });

    it("shows an icon alias as an icon, another value as an image, and none for an empty one", async () => {
        const wrapper = await mountCard([
            {subTitle: "a", content: "a", icon: "$help"},
            {subTitle: "b", content: "b", icon: "/logo.png"},
            {subTitle: "c", content: "c", icon: ""}
        ]);
        const [, alias, image, none] = wrapper.findAll(".v-card-title");

        expect([alias.find(".v-icon").exists(), alias.find(".v-img").exists()]).toEqual([true, false]);
        expect([image.find(".v-icon").exists(), image.find(".v-img").exists()]).toEqual([false, true]);
        expect(none.find("span").exists()).toBe(false);
        wrapper.unmount();
    });
});

describe.each([
    ["HelpContent", HelpContent, en.views.helpContent],
    ["PrivacyContent", PrivacyContent, en.views.privacyContent.general]
])("%s", (_name, view, texts) => {
    it("shows every section of the locale file with its text", async () => {
        const wrapper = await mountWithApp(view);

        const titles = wrapper.findAll(".v-card-title").map((title) => title.text());
        expect(titles).toEqual([texts.title, ...texts.paragraphs.map((section) => section.subTitle)]);
        expect(wrapper.findAll(".v-card-text").filter((text) => text.text() === "")).toHaveLength(0);
        wrapper.unmount();
    });
});
