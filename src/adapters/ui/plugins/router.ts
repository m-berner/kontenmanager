/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {createRouter, createWebHashHistory, type RouteRecordRaw} from "vue-router";

import type {ViewPathType, ViewTypeSelectionType} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {useRuntimeStore} from "@/adapters/ui/stores/runtime";

type RouteMeta = Omit<RouteRecordRaw, "path" | "name"> & {
    path: ViewPathType
    name: ViewTypeSelectionType
}

const routes: RouteMeta[] = [
    {
        path: "/",
        name: "home",
        components: {
            default: () => import("@/adapters/ui/views/HomeContent.vue"),
            title: () => import("@/adapters/ui/views/TitleBar.vue"),
            header: () => import("@/adapters/ui/views/HeaderBar.vue"),
            footer: () => import("@/adapters/ui/views/FooterBar.vue")
        }
    },
    {
        path: "/company",
        name: "company",
        components: {
            default: () => import("@/adapters/ui/views/CompanyContent.vue"),
            title: () => import("@/adapters/ui/views/TitleBar.vue"),
            header: () => import("@/adapters/ui/views/HeaderBar.vue"),
            info: () => import("@/adapters/ui/views/InfoBar.vue"),
            footer: () => import("@/adapters/ui/views/FooterBar.vue")
        }
    },
    {
        path: "/privacy",
        name: "privacy",
        components: {
            default: () => import("@/adapters/ui/views/PrivacyContent.vue"),
            title: () => import("@/adapters/ui/views/TitleBar.vue"),
            header: () => import("@/adapters/ui/views/HeaderBar.vue"),
            footer: () => import("@/adapters/ui/views/FooterBar.vue")
        }
    },
    {
        path: "/help",
        name: "help",
        components: {
            default: () => import("@/adapters/ui/views/HelpContent.vue"),
            title: () => import("@/adapters/ui/views/TitleBar.vue"),
            header: () => import("@/adapters/ui/views/HeaderBar.vue"),
            footer: () => import("@/adapters/ui/views/FooterBar.vue")
        }
    }
]
/**
 * Global router instance configured with hash history suitable for WebExtensions.
 *
 * Lazily loads view components and maps them to named views (default, title,
 * header, info, footer) per route.
 */
const routerInstance = createRouter({
    history: createWebHashHistory(),
    routes: routes as RouteRecordRaw[]
});

/**
 * After-each navigation hook to keep the runtime store's `currentView` in sync
 * with the active route. This also covers hard reloads so layout components can
 * render the correct state.
 *
 * A refused navigation is skipped: the page shown stays the same. Vuetify
 * refuses the browser's Back while a dialog or an alert is open.
 *
 * @param to - The target route.
 */
routerInstance.afterEach((to, _from, failure) => {
    if (failure) return;
    try {
        const runtime = useRuntimeStore();
        const routeName = to.name as ViewTypeSelectionType;
        if (routeName) {
            runtime.setCurrentView(routeName);
        }
    } catch (err) {
        // Pinia might not be ready in some unit-test contexts; fail silently.
        void err;
    }
});

/**
 * Synchronize once when the router becomes ready to cover the first
 * navigation on page load.
 */
routerInstance.isReady().then(() => {
    try {
        const runtime = useRuntimeStore();
        const routeName = routerInstance.currentRoute.value.name as ViewTypeSelectionType;
        if (routeName) {
            runtime.setCurrentView(routeName);
        }
    } catch (err) {
        // Ignore if Pinia is not active in this context.
        void err;
    }
}).catch((err: unknown) => {
    // isReady() rejects if the initial navigation's async route components
    // fail to load (e.g. a chunk missing after an extension update replaces
    // on-disk files a running page still references) — without this, that
    // becomes an unhandled promise rejection instead of a logged one.
    log("PLUGINS router: initial navigation failed", err, "warn");
});

/**
 * Exported wrapper exposing the configured Router instance for app setup.
 */
export default routerInstance;

log("PLUGINS router");
