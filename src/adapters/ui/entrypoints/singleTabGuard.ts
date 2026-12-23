/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {log} from "@/domain/utils/utils";

/**
 * Structural subset of the browser adapter needed to enforce a single app
 * tab; defined locally rather than importing the concrete `BrowserAdapter`
 * type so this module stays easy to unit-test with a plain mock.
 */
export type SingleTabGuardAdapter = {
    tabsGetCurrent: () => Promise<browser.tabs.Tab | undefined>;
    tabsQuery: () => Promise<browser.tabs.Tab[]>;
    tabsUpdate: (_tabId: number) => Promise<browser.tabs.Tab>;
    windowsUpdate: (_windowId: number) => Promise<void>;
    removeTab: (_tabId: number) => Promise<void>;
};

/** Name of the Web Lock that the running app tab holds. */
const APP_LOCK = "kontenmanager-app";
/**
 * How long a starting tab waits for the lock. A reloaded page or a duplicate
 * that was just closed needs a moment to release it.
 */
const APP_LOCK_WAIT_MS = 3000;

/**
 * Picks which of several app tabs survives: the lowest tab id, always.
 *
 * Shared by {@link ensureSingleAppTab} and `background.ts`'s toolbar-icon
 * handler, and both apply it to the *same candidate pool* (every app tab they
 * can see). That is what makes them agree structurally, also with three or more
 * app tabs after a session restore, rather than depending on query order or
 * monotonic tab ids.
 *
 * Callers must pass a non-empty list.
 */
export function pickSurvivor(tabs: browser.tabs.Tab[]): browser.tabs.Tab {
    return tabs.reduce((a, b) => ((a.id as number) < (b.id as number) ? a : b));
}

/**
 * Best-effort "focus the survivor, then close the other tab" sequence of
 * {@link ensureSingleAppTab}. Never throws — by the time it is called, it is
 * already decided that `tabIdToClose` must not stay open/mounted, regardless of
 * whether the courtesy focus step (or even the close itself) succeeds. A
 * failure here must not be allowed to leave two app tabs alive at once.
 */
async function focusThenClose(
    adapter: Pick<SingleTabGuardAdapter, "windowsUpdate" | "tabsUpdate" | "removeTab">,
    survivor: browser.tabs.Tab,
    tabIdToClose: number
): Promise<void> {
    try {
        if (survivor.windowId !== undefined) {
            await adapter.windowsUpdate(survivor.windowId);
        }
        if (survivor.id !== undefined) {
            await adapter.tabsUpdate(survivor.id);
        }
    } catch (focusErr) {
        log("ENTRYPOINTS singleTabGuard: failed to focus the surviving tab, closing the duplicate anyway", focusErr, "warn");
    }
    try {
        await adapter.removeTab(tabIdToClose);
    } catch (closeErr) {
        // Nothing more we can safely do here - the tab may end up stuck
        // open and unmounted (blank page) rather than closed. That's still
        // strictly better than mounting a second live app instance: the
        // user can close it manually, but two simultaneously-mounted tabs
        // would silently desync data.
        log("ENTRYPOINTS singleTabGuard: failed to close the duplicate tab", closeErr, "error");
    }
}

/**
 * Ensures at most one tab showing the extension's main app page is ever
 * open at once.
 *
 * Complements `background.ts`'s `onClick` handler, which only cleans up
 * duplicates on a toolbar click. Running at the app's own startup catches a tab
 * opened in any way: "Duplicate Tab" (which no extension can block), the app's
 * URL opened in a new tab, or a session restore with several app tabs.
 *
 * Deliberately no `tabs.onCreated` listener in the background to do this
 * sooner: Firefox reports a duplicated tab there as `about:blank`, so it could
 * never recognize one (measured in Firefox 162).
 *
 * Uses a deterministic tie-breaker (lowest tab id survives) rather than a
 * "whichever tab asks first wins" rule: two tabs opened at nearly the same
 * moment each run this check independently, but since both see the same
 * underlying tab list, both arrive at the same conclusion about who
 * survives — avoiding a race where either both tabs bow out (leaving
 * nothing open) or both consider themselves the survivor.
 *
 * @returns `true` if this tab is the sole/surviving app tab and startup
 *   should proceed to mount the app; `false` if this tab closed itself in
 *   favor of an already-open one and must not mount.
 */
export async function ensureSingleAppTab(adapter: SingleTabGuardAdapter): Promise<boolean> {
    try {
        const myTab = await adapter.tabsGetCurrent();
        if (myTab?.id === undefined) {
            // Not running inside an identifiable tab (e.g. an unusual
            // embedding context) - nothing to enforce, proceed normally.
            return true;
        }

        const appTabs = await adapter.tabsQuery();
        const otherTabs = appTabs.filter((tab) => tab.id !== undefined && tab.id !== myTab.id);
        if (otherTabs.length === 0) {
            return true;
        }

        const survivor = pickSurvivor([myTab, ...otherTabs]);

        if (survivor.id !== myTab.id) {
            log("ENTRYPOINTS singleTabGuard: another app tab already exists, closing this one", survivor.id);

            // Once we've determined this tab is NOT the survivor, it must not
            // mount, no matter what happens in focusThenClose() below. See
            // that function's own doc comment for why it can't fall through
            // to this function's outer catch's fail-open `return true`.
            await focusThenClose(adapter, survivor, myTab.id);
            return false;
        }

        // This tab is the survivor - clean up any other duplicate(s) too
        // (e.g. from a session restore reopening several saved app tabs).
        for (const tab of otherTabs) {
            if (tab.id !== undefined) {
                await adapter.removeTab(tab.id);
            }
        }
        return true;
    } catch (err) {
        // Never block the app from starting over a best-effort dedup check.
        log("ENTRYPOINTS singleTabGuard: check failed, proceeding to mount", err, "warn");
        return true;
    }
}

/**
 * Takes the lock that only one running app tab can hold, and keeps it until
 * the page goes away.
 *
 * Runs after {@link ensureSingleAppTab} and catches what that check cannot
 * see: Firefox for Android may leave open tabs out of `tabs.query`. The lock
 * does not tell which tab holds it, so this tab can neither focus nor close it.
 *
 * @param locks - Replaceable for tests.
 * @param waitMs - Replaceable for tests.
 * @returns `false` if another app tab is running and this one must not mount;
 *   `true` otherwise, also when the lock check itself fails.
 */
export function acquireAppLock(
    locks: Pick<LockManager, "request"> | undefined = globalThis.navigator?.locks,
    waitMs: number = APP_LOCK_WAIT_MS
): Promise<boolean> {
    if (!locks) return Promise.resolve(true);

    return new Promise((resolve) => {
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), waitMs);

        const holdUntilPageEnds = (): Promise<never> => {
            clearTimeout(timer);
            resolve(true);
            return new Promise<never>(() => undefined);
        };

        Promise.resolve()
            .then(() => locks.request(APP_LOCK, {signal: timeout.signal}, holdUntilPageEnds))
            .catch((err: unknown) => {
                clearTimeout(timer);
                if (timeout.signal.aborted) {
                    log("ENTRYPOINTS singleTabGuard: another app tab holds the lock", null, "warn");
                    resolve(false);
                    return;
                }
                // Never block the app from starting over a failed check.
                log("ENTRYPOINTS singleTabGuard: lock check failed, proceeding to mount", err, "warn");
                resolve(true);
            });
    });
}

/**
 * Reloads the page when the browser shows it from its back/forward cache.
 *
 * Such a page continues where it was left, without running `app.ts` again. So
 * {@link ensureSingleAppTab} is skipped, and if the app was opened in another
 * tab meanwhile, this one would work on outdated records and overwrite newer
 * ones. The reload loads current data and runs the check.
 *
 * @param reload - Replaceable for tests.
 */
export function reloadWhenRestoredFromCache(
    reload: () => void = () => globalThis.location.reload()
): void {
    globalThis.addEventListener("pageshow", (event) => {
        if (!event.persisted) return;
        log("ENTRYPOINTS singleTabGuard: restored from the back/forward cache, reloading");
        reload();
    });
}
