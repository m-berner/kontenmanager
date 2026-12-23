/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

// Lets TypeScript type-check import .vue files, which it can't parse natively.
declare module "*.vue" {
    import type {DefineComponent} from "vue";
    const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
    export default component;
}

// Filled in by vite.config.js when the app is built; not defined in unit tests.
declare const __BUILD_INFO__: {
    /** ISO timestamp. */
    time: string;
    /** Short hash, or "" when built without git. */
    commit: string;
    /** Whether the build contains changes that are not in `commit`. */
    modified: boolean;
};

// Vuetify's stylesheet entry ("vuetify/styles", a CSS-only export) ships no
// type declaration. TypeScript 6 type-checks side-effect imports by default
// (`noUncheckedSideEffectImports`), so `import "vuetify/styles"` in
// plugins/vuetify.ts needs this declaration to compile.
declare module "vuetify/styles";
