/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/** The startup PIN in the UI: lock screen, create dialog and options page. */

import {flushPromises, type VueWrapper} from "@vue/test-utils";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

vi.unmock("vuetify");

import en from "@/adapters/ui/_locales/en/gui.json";
import CreatePin from "@/adapters/ui/components/dialogs/CreatePin.vue";
import LockScreen from "@/adapters/ui/components/LockScreen.vue";
import StartupPinSettings from "@/adapters/ui/components/StartupPinSettings.vue";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {createTestAdapters, fieldByLabel, mountWithApp, typeInto} from "@test/mount";

const L = en.components.lockScreen;
const D = en.components.dialogs.createPin;
const O = en.views.optionsIndex.startupPin;
const R = en.validators.pinRules;

const pins = {status: vi.fn(), verify: vi.fn(), create: vi.fn(), change: vi.fn(), remove: vi.fn()};
const order: string[] = [];
const database = {deleteDatabase: vi.fn()};
const storage = {
    clearStorage: vi.fn(async () => void order.push("clear")),
    installStorageLocal: vi.fn(async () => void order.push("install"))
};
let wrapper: VueWrapper;
let alerts: ReturnType<typeof createTestAdapters>["alertAdapter"];

async function setup(component: Parameters<typeof mountWithApp>[0], state = "set", waitMs = 0) {
    pins.status.mockResolvedValue({state, waitMs});
    const adapters = createTestAdapters({
        pinAdapter: pins,
        databaseAdapter: database,
        storageAdapter: () => storage
    });
    alerts = adapters.alertAdapter;
    wrapper = await mountWithApp(component, {adapters, inLayout: component === LockScreen});
}

const unlocked = () => wrapper.findComponent(LockScreen).emitted("unlocked");
const click = async (selector: string) => {
    await wrapper.find(selector).trigger("click");
    await flushPromises();
};
const submit = async () => {
    await wrapper.find("form").trigger("submit");
    await flushPromises();
};

beforeEach(() => {
    order.length = 0;
    for (const mock of Object.values(pins)) mock.mockReset();
    database.deleteDatabase.mockReset().mockImplementation(async () => void order.push("database"));
});
afterEach(() => {
    wrapper?.unmount();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
});

describe("LockScreen", () => {
    it("checks at the fourth digit, and opens the app with the right PIN", async () => {
        await setup(LockScreen);
        pins.verify.mockResolvedValueOnce({ok: false, waitMs: 0}).mockResolvedValueOnce({ok: true, waitMs: 0});
        expect(document.activeElement).toBe(fieldByLabel(wrapper, L.pinLabel).element);

        await typeInto(wrapper, L.pinLabel, "123");
        expect(pins.verify).not.toHaveBeenCalled();
        await typeInto(wrapper, L.pinLabel, "1234");
        expect(wrapper.text()).toContain(L.wrong);
        expect(fieldByLabel(wrapper, L.pinLabel).element.value).toBe("");
        expect(unlocked()).toBeUndefined();

        await typeInto(wrapper, L.pinLabel, "0042");
        expect(unlocked()).toHaveLength(1);
    });

    it("does not check letters", async () => {
        await setup(LockScreen);
        await typeInto(wrapper, L.pinLabel, "12a4");

        expect(pins.verify).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(R.format);
    });

    it("counts down a wait that was running before, then takes a PIN again", async () => {
        vi.useFakeTimers({toFake: ["Date", "setInterval", "clearInterval"]});
        await setup(LockScreen, "set", 30_000);
        const input = () => fieldByLabel(wrapper, L.pinLabel).element;
        expect(wrapper.text()).toContain(L.wait.replace("{time}", "0:30"));
        expect(input().disabled).toBe(true);

        vi.advanceTimersByTime(10_000);
        await flushPromises();
        expect(wrapper.text()).toContain(L.wait.replace("{time}", "0:20"));

        vi.advanceTimersByTime(20_000);
        await flushPromises();
        expect(input().disabled).toBe(false);
    });

    it("stays locked if the check fails", async () => {
        await setup(LockScreen);
        pins.verify.mockRejectedValue(new Error("storage"));
        await typeInto(wrapper, L.pinLabel, "0042");

        expect(unlocked()).toBeUndefined();
        expect(alerts.feedbackError).toHaveBeenCalledTimes(1);
    });

    it("starts the wait that a wrong PIN causes", async () => {
        await setup(LockScreen);
        pins.verify.mockResolvedValue({ok: false, waitMs: 30_000});
        await typeInto(wrapper, L.pinLabel, "9999");

        expect(wrapper.text()).toContain(L.wait.replace("{time}", "0:30"));
        expect(fieldByLabel(wrapper, L.pinLabel).element.disabled).toBe(true);
    });

    it("still asks for the PIN if its status cannot be read", async () => {
        pins.status.mockRejectedValueOnce(new Error("storage"));
        await setup(LockScreen);

        expect(fieldByLabel(wrapper, L.pinLabel).element.disabled).toBe(false);
        expect(unlocked()).toBeUndefined();
    });

    describe("PIN forgotten", () => {
        const WORD = L.deleteLabel.replace("{word}", L.deleteWord);

        it("deletes everything after the typed word, the database first, also with a damaged PIN", async () => {
            const reload = vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
            await setup(LockScreen, "damaged");
            expect(wrapper.text()).toContain(L.damaged);
            await click("#startup-pin-forgotten");

            await typeInto(wrapper, WORD, "DELET");
            await submit();
            expect(order).toEqual([]);

            await typeInto(wrapper, WORD, " delete ");
            await submit();
            expect(order).toEqual(["database", "clear", "install"]);
            expect(reload).toHaveBeenCalledTimes(1);
        });

        it("deletes nothing when canceled, and forgets the typed word", async () => {
            await setup(LockScreen);
            await click("#startup-pin-forgotten");
            await typeInto(wrapper, WORD, L.deleteWord);
            await wrapper.findAll("button").find((button) => button.text() === L.cancel)!.trigger("click");
            await flushPromises();

            expect(order).toEqual([]);
            expect(document.activeElement).toBe(fieldByLabel(wrapper, L.pinLabel).element);
            await click("#startup-pin-forgotten");
            expect(fieldByLabel(wrapper, WORD).element.value).toBe("");
        });

        it("keeps the PIN if the database could not be deleted", async () => {
            const reload = vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
            await setup(LockScreen);
            database.deleteDatabase.mockRejectedValue(new Error("blocked"));
            await click("#startup-pin-forgotten");
            await typeInto(wrapper, WORD, L.deleteWord);
            await submit();

            expect(order).toEqual([]);
            expect(reload).not.toHaveBeenCalled();
            expect(alerts.feedbackError).toHaveBeenCalledTimes(1);
        });
    });
});

describe("CreatePin", () => {
    const ok = async () => {
        await (wrapper.vm as unknown as { onClickOk: () => Promise<void> }).onClickOk();
        await flushPromises();
    };

    it.each([["123", "123", R.format], ["0042", "0043", R.repeat]])(
        "does not save %s / %s", async (pin, repeat, message) => {
            await setup(CreatePin, "none");
            await typeInto(wrapper, D.pinLabel, pin);
            await typeInto(wrapper, D.repeatLabel, repeat);
            await ok();

            expect(pins.create).not.toHaveBeenCalled();
            expect(wrapper.text()).toContain(message);
        });

    it("saves the PIN and closes", async () => {
        await setup(CreatePin, "none");
        useRuntimeStore().setTeleport({dialogName: "createPin", dialogOk: true, dialogVisibility: true});
        await typeInto(wrapper, D.pinLabel, "0042");
        await typeInto(wrapper, D.repeatLabel, "0042");
        await ok();

        expect(pins.create).toHaveBeenCalledWith("0042");
        expect(useRuntimeStore().dialogVisibility).toBe(false);
        expect(alerts.feedbackSuccess).toHaveBeenCalledWith(D.title, D.success);
    });
});

describe("StartupPinSettings", () => {
    const typeNew = async (pin: string) => {
        await typeInto(wrapper, D.pinLabel, pin);
        await typeInto(wrapper, D.repeatLabel, pin);
    };

    it("creates a PIN, and then asks for it", async () => {
        await setup(StartupPinSettings, "none");
        expect(wrapper.find("#remove-startup-pin").exists()).toBe(false);
        await typeNew("0042");
        pins.status.mockResolvedValue({state: "set", waitMs: 0});
        await submit();

        expect(pins.create).toHaveBeenCalledWith("0042");
        expect(fieldByLabel(wrapper, O.currentLabel).element.value).toBe("");
        expect(wrapper.find("#save-startup-pin").text()).toBe(O.change);
    });

    it("offers to change the PIN if one was created in the app meanwhile", async () => {
        await setup(StartupPinSettings, "none");
        pins.create.mockRejectedValue(new Error("exists"));
        pins.status.mockResolvedValue({state: "set", waitMs: 0});
        await typeNew("0042");
        await submit();

        expect(alerts.feedbackError).toHaveBeenCalledTimes(1);
        expect(wrapper.find("#save-startup-pin").text()).toBe(O.change);
    });

    it("keeps the fields if an action fails and the PIN cannot be read either", async () => {
        await setup(StartupPinSettings, "none");
        pins.create.mockRejectedValue(new Error("storage"));
        pins.status.mockRejectedValue(new Error("storage"));
        await typeNew("0042");
        await submit();

        expect(alerts.feedbackError).toHaveBeenCalledTimes(1);
        expect(fieldByLabel(wrapper, D.pinLabel).element.value).toBe("0042");
    });

    it("changes the PIN only with the current one", async () => {
        await setup(StartupPinSettings);
        await typeNew("2222");
        await submit();
        expect(pins.change).not.toHaveBeenCalled();

        pins.change.mockResolvedValueOnce({ok: false, waitMs: 0}).mockResolvedValueOnce({ok: true, waitMs: 0});
        await typeInto(wrapper, O.currentLabel, "1111");
        await submit();
        expect(wrapper.text()).toContain(L.wrong);
        expect(alerts.feedbackSuccess).not.toHaveBeenCalled();

        await typeInto(wrapper, O.currentLabel, "0042");
        await submit();
        expect(pins.change).toHaveBeenLastCalledWith("0042", "2222");
        expect(alerts.feedbackSuccess).toHaveBeenCalledWith(O.title, O.changed);
    });

    it("removes the PIN without a new one, and says how long to wait", async () => {
        await setup(StartupPinSettings);
        pins.remove.mockResolvedValueOnce({ok: false, waitMs: 30_000}).mockResolvedValueOnce({ok: true, waitMs: 0});
        await typeInto(wrapper, O.currentLabel, "1111");
        await click("#remove-startup-pin");
        expect(wrapper.text()).toContain(L.wait.replace("{time}", "0:30"));

        await typeInto(wrapper, O.currentLabel, "0042");
        await click("#remove-startup-pin");
        expect(pins.remove).toHaveBeenLastCalledWith("0042");
        expect(alerts.feedbackSuccess).toHaveBeenCalledWith(O.title, O.removed);
    });

    it("reports a failed save, and keeps what was typed", async () => {
        await setup(StartupPinSettings, "none");
        pins.create.mockRejectedValue(new Error("quota"));
        await typeNew("0042");
        await submit();

        expect(alerts.feedbackError).toHaveBeenCalledWith(O.title, expect.any(Error), {});
        expect(alerts.feedbackSuccess).not.toHaveBeenCalled();
        expect(fieldByLabel(wrapper, D.pinLabel).element.value).toBe("0042");
    });

    it("offers nothing to change for a damaged PIN", async () => {
        await setup(StartupPinSettings, "damaged");

        expect(wrapper.text()).toContain(L.damaged);
        expect(wrapper.find("form").exists()).toBe(false);
    });

    it("reports a status that cannot be read, and does not claim that there is no PIN", async () => {
        pins.status.mockRejectedValueOnce(new Error("storage"));
        await setup(StartupPinSettings);

        expect(alerts.feedbackError).toHaveBeenCalledWith(O.title, expect.any(Error), {});
        expect(wrapper.find("form").exists()).toBe(false);
    });
});
