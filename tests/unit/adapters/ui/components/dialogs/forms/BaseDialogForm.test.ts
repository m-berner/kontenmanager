/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The error boundary of every form dialog: a form that could not be shown must not be saved. */

import {flushPromises} from "@vue/test-utils";
import {afterEach, describe, expect, it, vi} from "vitest";
import {defineComponent, h} from "vue";

vi.unmock("vuetify");

import en from "@/adapters/ui/_locales/en/gui.json";
import BaseDialogForm from "@/adapters/ui/components/dialogs/forms/BaseDialogForm.vue";
import type {FormContract} from "@/domain/types";
import {createTestAdapters, mountWithApp} from "@test/mount";

const T = en.components.dialogs.forms.baseDialogForm;

async function setup(fails: boolean) {
    const Content = defineComponent({
        setup() {
            if (fails) throw new Error("broken field");
            return () => h("p", "the fields");
        }
    });
    const adapters = createTestAdapters();
    const wrapper = await mountWithApp(
        defineComponent({render: () => h(BaseDialogForm, {isLoading: false}, () => h(Content))}), {adapters}
    );
    await flushPromises();
    const {formRef} = wrapper.findComponent(BaseDialogForm).vm as unknown as { formRef: FormContract };
    return {wrapper, alerts: adapters.alertAdapter, validate: () => formRef.validate()};
}

afterEach(() => {
    document.body.innerHTML = "";
});

describe("BaseDialogForm", () => {
    it("shows its fields, and is valid without rules", async () => {
        const {wrapper, alerts, validate} = await setup(false);

        expect(wrapper.text()).toContain("the fields");
        expect((await validate()).valid).toBe(true);
        expect(alerts.feedbackError).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("reports content that fails, says so in its place, and can no longer be saved", async () => {
        const {wrapper, alerts, validate} = await setup(true);

        expect(alerts.feedbackError).toHaveBeenCalledWith(T.errorTitle, expect.any(Error), expect.anything());
        expect(wrapper.text()).toContain(T.loadError);
        expect((await validate()).valid).toBe(false);
        wrapper.unmount();
    });
});
