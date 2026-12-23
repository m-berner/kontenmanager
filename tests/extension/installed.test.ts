/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * The finished .xpi, installed in a real Firefox (I8). The e2e tests load the
 * app as an ordinary web page with a simulated `browser`, so they cannot see
 * what depends on the installation: manifest, permissions, tabs, storage.
 *
 * The tests build on each other: they share one Firefox and its app tab.
 */

import {existsSync} from "node:fs";
import {createServer} from "node:http";
import type {AddressInfo} from "node:net";
import {resolve} from "node:path";
import {afterAll, beforeAll, describe, expect, it, onTestFinished, vi} from "vitest";

import {type Firefox, startFirefoxWith} from "./firefox";

const ID = "kontenmanager@gmx.de";
const XPI = resolve(process.env.EXTENSION_XPI ?? "releases/firefox/kontenmanager@gmx.de.xpi");

const APP_PAGE = "/adapters/ui/entrypoints/app.html";
const OPTIONS_PAGE = "/adapters/ui/entrypoints/options.html";
const WAIT = {timeout: 15_000, interval: 100};

/** Lets the scripts below find the app's tabs. */
const APP_TABS = `
    const appUrl = "moz-extension://" + WebExtensionPolicy.getByID("${ID}").mozExtensionHostname + "${APP_PAGE}";
    const appTabs = () => [...gBrowser.tabs].filter((tab) => tab.linkedBrowser.currentURI.spec.startsWith(appUrl));
`;

let firefox: Firefox;

const clickToolbarButton = () => firefox.run(`
    const base = "${ID}".replace(/[^a-z0-9_-]/g, "_");
    const widget = window.document.getElementById(base + "-browser-action")
        ?? window.document.getElementById(base + "-BAP");
    (widget.querySelector(".unified-extensions-item-action-button") ?? widget).click();
`);

/** All tabs, the app's tabs, and whether the first app tab is the one shown. */
const tabs = () => firefox.run<{ all: number; app: number; appShown: boolean }>(`${APP_TABS}
    return {all: gBrowser.tabs.length, app: appTabs().length, appShown: gBrowser.selectedTab === appTabs()[0]};
`);

/**
 * Fails until the app has started: the header appears once the database has been
 * read. The network never answers (see firefox.ts), and the app's requests time
 * out after 30 seconds, so this also fails if the start waits for them.
 */
const expectAppStarted = () => vi.waitFor(async () => {
    const started = await firefox.runInPage<boolean>(APP_PAGE, `
        return document.readyState === "complete" && document.querySelector("header.v-app-bar") !== null;
    `);
    expect(started).toBe(true);
}, WAIT);

/** Marks the running page. A reload removes the mark. */
const markPage = () => firefox.runInPage(APP_PAGE, "document.documentElement.dataset.marked = 'true';");
const isMarked = () => firefox.runInPage<boolean>(APP_PAGE, "return document.documentElement.dataset.marked === 'true';");

describe("installed extension", () => {
    beforeAll(async () => {
        if (!existsSync(XPI)) throw new Error(`${XPI} is missing. Run "npm run build:prod" first.`);
        firefox = await startFirefoxWith(XPI);
    });

    afterAll(() => firefox?.quit());

    it("opens and starts the app with the toolbar button, without waiting for the network", async () => {
        await clickToolbarButton();
        await vi.waitFor(async () => expect(await tabs()).toMatchObject({app: 1, appShown: true}), WAIT);
        await expectAppStarted();
    });

    it("has persistent storage, so Firefox does not evict the data", async () => {
        await vi.waitFor(async () => {
            expect(await firefox.runInPage(APP_PAGE, "return navigator.storage.persisted();")).toBe(true);
        }, WAIT);
    });

    it("has written its default settings", async () => {
        const settings = await firefox.runInPage<Record<string, unknown>>(APP_PAGE, `
            return window.wrappedJSObject.browser.storage.local.get().then((all) => JSON.parse(JSON.stringify(all)));
        `);
        expect(settings).toMatchObject({sSkin: "ocean", sCurrency: "EUR"});
    });

    it.each([
        ["Duplicate Tab", "gBrowser.duplicateTab(appTabs()[0])"],
        ["its address in a new tab", "gBrowser.addTrustedTab(appUrl)"]
    ])("stays the only app tab after %s", async (_name, open) => {
        await markPage();
        const before = await tabs();

        // Waits for the new tab to close: the count alone would also be right
        // before the new tab has loaded.
        await firefox.run(`${APP_TABS}
            const tab = ${open};
            gBrowser.selectedTab = tab;
            await new Promise((resolve, reject) => {
                tab.addEventListener("TabClose", resolve, {once: true});
                window.setTimeout(() => reject(new Error("the second app tab stayed open")), 20_000);
            });
        `);

        await vi.waitFor(async () => expect(await tabs()).toEqual({...before, app: 1, appShown: true}), WAIT);
        expect(await isMarked()).toBe(true); // the original page, still running
    });

    it("goes back to the open app tab with the toolbar button", async () => {
        await firefox.run("gBrowser.selectedTab = gBrowser.addTrustedTab('about:blank');");
        expect(await tabs()).toMatchObject({app: 1, appShown: false});

        await clickToolbarButton();

        await vi.waitFor(async () => expect(await tabs()).toMatchObject({app: 1, appShown: true}), WAIT);
        expect(await isMarked()).toBe(true);
    });

    // Firefox shows the old page from its cache then, possibly with outdated
    // records. It does so only while no other page of the extension is alive,
    // so the background script is put to sleep first, as Firefox does itself
    // when it has been idle for a while.
    it("starts afresh when going back to it in the tab's history", async () => {
        const server = createServer((_request, response) => {
            response.setHeader("Content-Type", "text/html");
            response.end("<!DOCTYPE html><title>Other page</title>");
        });
        await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
        onTestFinished(() => void server.close());
        const otherPage = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

        await markPage();
        await firefox.run(`${APP_TABS}
            await WebExtensionPolicy.getByID("${ID}").extension.terminateBackground();
            const browser = appTabs()[0].linkedBrowser;
            const shows = (test) => new Promise((resolve, reject) => {
                const started = Date.now();
                const check = () => {
                    if (test(browser.currentURI.spec) && !browser.webProgress.isLoadingDocument) resolve();
                    else if (Date.now() - started > 20_000) reject(new Error("still at " + browser.currentURI.spec));
                    else window.setTimeout(check, 50);
                };
                check();
            });
            browser.fixupAndLoadURIString(args[0], {
                triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
            });
            await shows((url) => url === args[0]);
            browser.goBack();
            await shows((url) => url.startsWith(appUrl));
        `, otherPage);

        await vi.waitFor(async () => expect(await isMarked()).toBe(false), WAIT);
        await expectAppStarted();
    });

    it("shows on the options page which build it is", async () => {
        await firefox.run(`gBrowser.selectedTab = gBrowser.addTrustedTab(
            "moz-extension://" + WebExtensionPolicy.getByID("${ID}").mozExtensionHostname + "${OPTIONS_PAGE}");`);
        await vi.waitFor(async () => {
            const text = await firefox.runInPage<string | undefined>(OPTIONS_PAGE,
                "return document.getElementById('build-info')?.textContent;");
            // The commit is missing only when built without git.
            expect(text).toMatch(/\d{4}\.\d+.*commit [0-9a-f]{7}/is);
        }, WAIT);
    });
});
