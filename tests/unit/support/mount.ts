/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Mounts a real component with real Vuetify, real i18n, a fresh Pinia and
 * the given adapters (W14 in ISSUES.md).
 *
 * What these tests are for: the bugs that plain-TS unit tests cannot see,
 * because they sit between Vuetify and the app. Vuetify hands a number
 * field's value and its rules a **string**; it runs a disabled field's rules;
 * `defineExpose` unwraps refs. Each of those once broke every dialog of a kind
 * without a single failing test. So mount with the real thing and type
 * strings into real inputs, the way a user does.
 *
 * A test file that uses this MUST start with `vi.unmock("vuetify")`:
 * `vitest-setup.js` replaces the bare `vuetify` module (for `useTheme`) in
 * every file, which would leave `createVuetify` undefined here. The
 * components themselves are auto-imported from `vuetify/components/...` by
 * vite-plugin-vuetify and are not affected by that mock.
 */

import {type DOMWrapper, flushPromises, mount, type VueWrapper} from "@vue/test-utils";
import {type Component, defineComponent, h, type Plugin} from "vue";
import {vi} from "vitest";
import {createVuetify} from "vuetify";
import {VLayout, VSelect, VTextField} from "vuetify/components";

import type {Adapters} from "@/adapters/driven/types";
import {provideAdapters} from "@/adapters/context";
import {createTaskAdapter} from "@/adapters/driven/taskAdapter";
import {createI18nPlugin} from "@/adapters/ui/plugins/i18n";
import {setActiveTestPinia} from "@test/pinia";

/** Browser APIs Vuetify touches that happy-dom does not provide. */
function stubMissingBrowserApis(): void {
    class NoopObserver {
        observe(): void {
        }

        unobserve(): void {
        }

        disconnect(): void {
        }

        takeRecords(): [] {
            return [];
        }
    }

    if (!("ResizeObserver" in globalThis)) vi.stubGlobal("ResizeObserver", NoopObserver);
    if (!("IntersectionObserver" in globalThis)) vi.stubGlobal("IntersectionObserver", NoopObserver);
    // Read by VOverlay's location strategy, e.g. BaseDialogForm's saving spinner.
    if (!("visualViewport" in globalThis)) {
        vi.stubGlobal("visualViewport", {
            width: 1024,
            height: 768,
            offsetLeft: 0,
            offsetTop: 0,
            pageLeft: 0,
            pageTop: 0,
            scale: 1,
            addEventListener: () => undefined,
            removeEventListener: () => undefined
        });
    }
}

/**
 * Adapters for a mounted component: inert stand-ins, except the real
 * `taskAdapter`. Override whatever the component under test calls. The forms'
 * validation rules are imported directly, so they are always the real ones.
 */
export function createTestAdapters(overrides: Partial<Record<keyof Adapters, unknown>> = {}): Adapters {
    return {
        // Real: submitGuard's connection check and timeouts run through it. A
        // missing taskAdapter surfaces as "no database connection", not a TypeError.
        taskAdapter: createTaskAdapter(),
        browserAdapter: {
            getMessage: (key: string) => key,
            getUserLocale: () => "en-US"
        },
        alertAdapter: {
            feedbackSuccess: vi.fn().mockResolvedValue(undefined),
            feedbackInfo: vi.fn().mockResolvedValue(undefined),
            feedbackWarning: vi.fn().mockResolvedValue(undefined),
            feedbackError: vi.fn().mockResolvedValue(undefined),
            feedbackConfirm: vi.fn().mockResolvedValue(true)
        },
        databaseAdapter: {
            isConnected: () => true,
            atomicImport: vi.fn().mockResolvedValue(undefined)
        },
        storageAdapter: () => ({
            setStorage: vi.fn().mockResolvedValue(undefined),
            getStorage: vi.fn().mockResolvedValue({})
        }),
        pinAdapter: {
            status: vi.fn().mockResolvedValue({state: "none", waitMs: 0})
        },
        ...overrides
    } as unknown as Adapters;
}

/**
 * Mounts `component` with the app's plugins. Pinia is created fresh and made
 * active before mounting, so a test can seed stores right after this returns
 * or (via `beforeMount`) before the component's setup runs.
 */
export async function mountWithApp<C extends Component>(
    component: C,
    options: {
        adapters?: Adapters;
        props?: Record<string, unknown>;
        /** Runs after Pinia is active and before the component mounts: seed stores here. */
        beforeMount?: () => void;
        /**
         * Mount inside a `v-layout`, which layout parts such as `v-app-bar`
         * require. The returned wrapper is then the layout's: find the
         * component in it with `findComponent` if its `vm` is needed.
         */
        inLayout?: boolean;
        /** Further plugins, e.g. a router for a component with a `RouterLink`. */
        plugins?: Plugin[];
    } = {}
): Promise<VueWrapper> {
    stubMissingBrowserApis();
    const pinia = setActiveTestPinia();
    options.beforeMount?.();

    const adapters = options.adapters ?? createTestAdapters();
    const i18n = createI18nPlugin({getUserLocale: () => "en-US"});
    const vuetify = createVuetify();

    const root: Component = options.inLayout
        ? defineComponent({render: () => h(VLayout, () => h(component as Component, options.props))})
        : component;

    const wrapper = mount(root, {
        props: options.inLayout ? undefined : options.props,
        attachTo: document.body,
        global: {
            plugins: [
                pinia,
                i18n,
                vuetify,
                {install: (app) => provideAdapters(app, adapters)},
                ...(options.plugins ?? [])
            ]
        }
    });
    await flushPromises();
    return wrapper as VueWrapper;
}

/**
 * The input of the text field with this label, as a user sees it. Fails
 * loudly when there is none, so a test cannot silently skip a field that a
 * `v-if` hid (the e2e addBooking test once passed for exactly that reason).
 * A label that shows the typed value too can be given as a pattern.
 */
export function fieldByLabel(wrapper: VueWrapper, label: string | RegExp): DOMWrapper<HTMLInputElement> {
    const field = wrapper.findAllComponents(VTextField).find((c) => {
        const text = String(c.props("label"));
        return typeof label === "string" ? text === label : label.test(text);
    });
    if (!field) {
        throw new Error(`No text field labelled "${label}"`);
    }
    return field.find("input");
}

/** Types `text` into the field with this label: Vuetify receives a string. */
export async function typeInto(wrapper: VueWrapper, label: string | RegExp, text: string): Promise<void> {
    await fieldByLabel(wrapper, label).setValue(text);
    await flushPromises();
}

/**
 * Picks `value` in the select with this label. Emits the update the select
 * itself emits when an item is clicked; opening Vuetify's teleported menu in
 * happy-dom adds nothing the test is about.
 */
export async function pickInSelect(wrapper: VueWrapper, label: string, value: unknown): Promise<void> {
    const select = wrapper.findAllComponents(VSelect).find((c) => c.props("label") === label);
    if (!select) {
        throw new Error(`No select labelled "${label}"`);
    }
    select.vm.$emit("update:modelValue", value);
    await flushPromises();
}

/**
 * Enters an amount into the `index`-th currency field inside the fieldset with
 * this legend (0 = credit, 1 = debit), the way `CurrencyInput` takes it: focus,
 * type, blur. It parses on blur.
 */
export async function typeAmount(
    wrapper: VueWrapper,
    legend: string,
    index: 0 | 1,
    text: string
): Promise<void> {
    const fieldset = wrapper.findAll("fieldset").find((f) => f.find("legend").text() === legend);
    if (!fieldset) {
        throw new Error(`No fieldset with legend "${legend}"`);
    }
    const input = fieldset.findAll("input")[index];
    await input.trigger("focus");
    await input.setValue(text);
    await input.trigger("blur");
    await flushPromises();
}
