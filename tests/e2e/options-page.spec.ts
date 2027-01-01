import {expect, test} from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import {blockExternalRequests, getBuildDir, startStaticServer, stubBrowser} from "./support/harness";

async function getStorageValue(page: import("@playwright/test").Page, key: string): Promise<unknown> {
    const stored = await page.evaluate((k) => (window as unknown as {
        browser: { storage: { local: { get: (_k?: unknown) => Promise<Record<string, unknown>> } } }
    }).browser.storage.local.get(k), key);
    return stored[key];
}

test.describe("Options page (firefox)", () => {
    test.beforeEach(async () => {
        const buildDir = getBuildDir();
        const manifestPath = path.join(buildDir, "manifest.json");
        await expect(async () => fs.access(manifestPath)).resolves.toBeUndefined();
    });

    test("themeSelector: changes the active skin and persists it to storage", async ({page}) => {
        const server = await startStaticServer(getBuildDir());
        try {
            await page.addInitScript(stubBrowser);
            await page.goto(`${server.baseUrl}/adapters/ui/entrypoints/options.html`, {waitUntil: "load"});

            const darkRadio = page.locator('input[type="radio"][value="dark"]');
            await expect(darkRadio).toBeVisible({timeout: 15_000});
            // Retry the click itself, not just the outcome: under CPU contention (a
            // full parallel e2e run) Playwright's own log showed a forced click
            // land on the right native input, yet its `checked` state never flipped
            // — a one-shot Vuetify/Vue reactivity race, not a missed click. `check()`
            // alone still throws the first time that happens; wrapping in `toPass`
            // re-issues the click+verify pair until it actually takes.
            await expect(async () => {
                await darkRadio.check({force: true});
                await expect(darkRadio).toBeChecked();
            }).toPass({timeout: 15_000});

            await expect.poll(() => getStorageValue(page, "sSkin"), {timeout: 10_000}).toBe("dark");
        } finally {
            await server.close();
        }
    });

    test("serviceSelector: changes the market data provider and persists it to storage", async ({page}) => {
        const server = await startStaticServer(getBuildDir());
        try {
            await page.addInitScript(stubBrowser);
            await page.goto(`${server.baseUrl}/adapters/ui/entrypoints/options.html`, {waitUntil: "load"});

            // Tab index 1 = "Services" / "Dienste" (ServiceSelector).
            await page.locator(".v-tab").nth(1).click();

            const goyaxRadio = page.locator('input[type="radio"][value="goyax"]');
            await expect(goyaxRadio).toBeVisible({timeout: 15_000});
            // See the matching comment on `darkRadio` above: retry the click+verify
            // pair (not just a single forced click) to ride out the occasional
            // Vuetify/Vue reactivity race under a heavily parallel e2e run.
            await expect(async () => {
                await goyaxRadio.check({force: true});
                await expect(goyaxRadio).toBeChecked();
            }).toPass({timeout: 15_000});

            await expect.poll(() => getStorageValue(page, "sService"), {timeout: 10_000}).toBe("goyax");
        } finally {
            await server.close();
        }
    });

    test("marketPreferences: adds and removes a stock exchange entry", async ({page}) => {
        const server = await startStaticServer(getBuildDir());
        try {
            await page.addInitScript(stubBrowser);
            await page.goto(`${server.baseUrl}/adapters/ui/entrypoints/options.html`, {waitUntil: "load"});

            // Tab index 3 = "Stock exchanges" / "Marktplätze" (DynamicList, MARKETS type).
            // Unlike the EXCHANGES type, MARKETS doesn't trigger a real network fetch on add.
            await page.locator(".v-tab").nth(3).click();

            const uniqueMarket = `TESTMKT${Date.now()}`;
            const input = page.getByRole("textbox", {name: /(New stock exchange|Neuer Marktplatz)/i});
            await expect(input).toBeVisible({timeout: 10_000});
            await input.fill(uniqueMarket);
            await page.locator(".v-card-actions button:visible").click();

            await expect(page.getByText(uniqueMarket)).toBeVisible({timeout: 10_000});
            await expect.poll(() => getStorageValue(page, "sMarkets"), {timeout: 10_000})
                .toEqual(expect.arrayContaining([uniqueMarket]));

            // Remove it again via the list items prepend ($close) button.
            const listItem = page.locator(".v-list-item", {hasText: uniqueMarket});
            await listItem.locator("button").click();

            await expect(page.getByText(uniqueMarket)).toHaveCount(0);
            await expect.poll(async () => {
                const stored = await getStorageValue(page, "sMarkets") as string[] | undefined;
                return stored?.includes(uniqueMarket) ?? false;
            }, {timeout: 10_000}).toBe(false);
        } finally {
            await server.close();
        }
    });

    test("marketPreferences: clearing the input via its X does not break the DynamicList card", async ({page}) => {
        // Regression test for the clearable-null render crash.
        //
        // Vuetify's clear button does NOT write "" — VTextField wires it to
        // useValidation()'s reset(), which assigns `model.value = null`. The add
        // button's `:disabled="!newItem?.trim() || isAdding"` therefore evaluates
        // against null, and before the `?.` it threw
        // "Cannot read properties of null (reading 'trim')" *inside the render
        // function*. TypeScript could never catch it: the v-model prop is typed
        // `any`, so a `ref<string>` was never contradicted.
        //
        // The sibling test above removes entries via the LIST ITEM's X, which
        // never touches this path — this is the only test that clicks the text
        // field's own clearable control.
        const server = await startStaticServer(getBuildDir());
        const pageErrors: string[] = [];
        page.on("pageerror", (err) => pageErrors.push(err.message));
        page.on("console", (msg) => {
            if (msg.type() === "error") pageErrors.push(msg.text());
        });

        try {
            await page.addInitScript(stubBrowser);
            await page.goto(`${server.baseUrl}/adapters/ui/entrypoints/options.html`, {waitUntil: "load"});

            // Tab index 3 = MARKETS, which (unlike EXCHANGES) does no network fetch on add.
            await page.locator(".v-tab").nth(3).click();

            const input = page.getByRole("textbox", {name: /(New stock exchange|Neuer Marktplatz)/i});
            await expect(input).toBeVisible({timeout: 10_000});
            const addButton = page.locator(".v-card-actions button:visible");

            await input.fill("WILL_BE_CLEARED");
            await expect(addButton).toBeEnabled();

            // The crash trigger: Vuetify's own clear affordance, not the list row's.
            await page.locator(".v-field__clearable").click();

            // The sharpest signal that the binding re-evaluated instead of throwing.
            // Pre-fix, the render aborted mid-update, so the button kept its stale
            // ENABLED state; post-fix it correctly flips to disabled on the empty value.
            await expect(addButton).toBeDisabled({timeout: 10_000});
            expect(pageErrors.filter((e) => /reading 'trim'|of null/i.test(e))).toEqual([]);

            // ...and the card must still be usable afterward, not just non-throwing:
            // a broken render function would keep failing on every later update.
            const uniqueMarket = `CLEARTEST${Date.now()}`;
            await input.fill(uniqueMarket);
            await expect(addButton).toBeEnabled();
            await addButton.click();

            await expect(page.getByText(uniqueMarket)).toBeVisible({timeout: 10_000});
            await expect.poll(() => getStorageValue(page, "sMarkets"), {timeout: 10_000})
                .toEqual(expect.arrayContaining([uniqueMarket]));
        } finally {
            await server.close();
        }
    });

    test("marketPreferences: toggles an index's visibility checkbox and persists it", async ({page}) => {
        const server = await startStaticServer(getBuildDir());
        try {
            await page.addInitScript(stubBrowser);
            await page.goto(`${server.baseUrl}/adapters/ui/entrypoints/options.html`, {waitUntil: "load"});

            // Tab index 4 = "Indexes" (CheckboxGrid, INDEXES type).
            await page.locator(".v-tab").nth(4).click();

            const daxCheckbox = page.getByRole("checkbox", {name: "DAX"});
            await expect(daxCheckbox).toBeVisible({timeout: 10_000});

            // DAX starts CHECKED, and asserting that is half the point of this
            // test. `stubBrowser` boots with empty storage, so `sIndexes` is
            // absent and the settings store falls back to its documented default
            // of ["dax", "dow"] — which is what the InfoBar renders too.
            //
            // This used to assert the opposite (click once, expect "dax" to
            // appear in storage). That passed only because CheckboxGrid read
            // storage itself and did `Array.isArray(stored) ? … : []`, so an
            // absent key seeded NO defaults and the grid contradicted the state
            // the rest of the app was using. Commit a5a2b4e gave the four list
            // settings a single owner in the store, which applies the default —
            // so the first click now unchecks. The app is right; the old
            // expectation had encoded the inconsistency.
            await expect(daxCheckbox).toBeChecked();

            // Toggle OFF: "dax" leaves storage, and the sibling default survives
            // — a write that clobbered the whole key would also satisfy a bare
            // "dax is gone" check.
            await daxCheckbox.click();
            await expect(daxCheckbox).not.toBeChecked();
            await expect.poll(() => getStorageValue(page, "sIndexes"), {timeout: 10_000})
                .toEqual(["dow"]);

            // Toggle back ON: proves the round trip, not just one direction.
            await daxCheckbox.click();
            await expect(daxCheckbox).toBeChecked();
            await expect.poll(() => getStorageValue(page, "sIndexes"), {timeout: 10_000})
                .toEqual(expect.arrayContaining(["dax", "dow"]));
        } finally {
            await server.close();
        }
    });

    test("startupPin: a PIN created here locks the app until it is entered", async ({page}) => {
        const server = await startStaticServer(getBuildDir());
        try {
            await page.addInitScript(stubBrowser);
            await blockExternalRequests(page, server.baseUrl);
            await page.goto(`${server.baseUrl}/adapters/ui/entrypoints/options.html`, {waitUntil: "load"});

            // Tab index 7 = "Startup PIN" / "Start-PIN" (StartupPinSettings).
            await page.locator(".v-tab").nth(7).click();
            const fields = page.locator('input[type="password"]');
            await expect(fields).toHaveCount(2, {timeout: 15_000});
            await fields.nth(0).fill("0042");
            await fields.nth(1).fill("0042");
            await page.locator("#save-startup-pin").click();
            await expect.poll(() => getStorageValue(page, "sStartupPin"), {timeout: 10_000}).toBeTruthy();
            const record = await getStorageValue(page, "sStartupPin");

            // The stubbed storage starts empty on every page, so the PIN is put back before the app reads it.
            await page.addInitScript((value) => {
                void (window as unknown as {
                    browser: { storage: { local: { set: (_i: unknown) => Promise<void> } } }
                }).browser.storage.local.set({sStartupPin: value});
            }, record);
            await page.goto(`${server.baseUrl}/adapters/ui/entrypoints/app.html`, {waitUntil: "load"});

            const pin = page.locator("#startup-pin");
            await expect(pin).toBeVisible({timeout: 45_000});
            await pin.fill("1111");
            await expect(page.getByText(/Wrong PIN|Falsche PIN/)).toBeVisible({timeout: 10_000});
            await expect(page.locator("header.v-app-bar")).toHaveCount(0);

            await pin.fill("0042");
            await expect(page.locator("header.v-app-bar").first()).toBeVisible({timeout: 45_000});
        } finally {
            await server.close();
        }
    });
});
