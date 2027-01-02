/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeEach, describe, expect, it, vi} from "vitest";
import {setActiveTestPinia} from "@test/pinia";

const feedbackInfo = vi.fn().mockResolvedValue(undefined);
const feedbackError = vi.fn().mockResolvedValue(undefined);
const clearCache = vi.fn();
const updateExchangeRates = vi.fn().mockResolvedValue(undefined);
const fetchMinRateMaxData = vi.fn();
const openOptionsPage = vi.fn().mockResolvedValue(undefined);

vi.mock("@/adapters/context", () => ({
    useAdapters: () => ({
        appAdapter: {updateExchangeRates},
        alertAdapter: {feedbackInfo, feedbackError},
        browserAdapter: {getUserLocale: () => "de-DE", openOptionsPage},
        fetchAdapter: {fetchMinRateMaxData, fetchDateData: vi.fn().mockResolvedValue([]), clearCache},
        storageAdapter: () => ({getStorage: vi.fn().mockResolvedValue({})})
    })
}));

import {useHeaderBarActions} from "@/adapters/ui/composables/useHeaderBarActions";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {makeAccountDb, makeBookingDb, makeBookingTypeDb, makeStockDb} from "@test/usecases";

const t = (key: string) => key;

function clickEventFor(id: string, bubbledFromChild = false): Event {
    const el = document.createElement("button");
    el.id = id;
    if (bubbledFromChild) {
        const child = document.createElement("span");
        el.appendChild(child);
        return {currentTarget: el, target: child} as unknown as Event;
    }
    return {currentTarget: el, target: el} as unknown as Event;
}

describe("useHeaderBarActions", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setActiveTestPinia();
    });

    describe("onIconClick element resolution", () => {
        it("resolves the action from the id of currentTarget", async () => {
            const runtime = useRuntimeStore();
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("addStock"));

            expect(runtime.dialogName).toBe("addStock");
        });

        it("falls back to the closest ancestor id when the click bubbled from a child element", async () => {
            const runtime = useRuntimeStore();
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("addStock", true));

            expect(runtime.dialogName).toBe("addStock");
        });

        it("does nothing when the clicked element has no id", async () => {
            const runtime = useRuntimeStore();
            const {onIconClick} = useHeaderBarActions(t);
            const el = document.createElement("div");

            await onIconClick({currentTarget: el, target: el} as unknown as Event);

            expect(runtime.dialogName).toBeUndefined();
        });

        it("does nothing when the id does not match a known action", async () => {
            const runtime = useRuntimeStore();
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("someUnrelatedButton"));

            expect(runtime.dialogName).toBeUndefined();
        });
    });

    describe("account-gated actions", () => {
        it("updateAccount shows a notice instead of opening the dialog when there are no accounts", async () => {
            const runtime = useRuntimeStore();
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("updateAccount"));

            expect(feedbackInfo).toHaveBeenCalledWith("views.headerBar.infoTitle", "views.headerBar.messages.noAccount");
            expect(runtime.dialogName).toBeUndefined();
        });

        it("updateAccount opens the dialog once an account is active", async () => {
            const records = useRecordsStore();
            const runtime = useRuntimeStore();
            const settings = useSettingsStore();
            records.accounts.add(makeAccountDb({cID: 1}));
            settings.activeAccountId = 1;
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("updateAccount"));

            expect(feedbackInfo).not.toHaveBeenCalled();
            expect(runtime.dialogName).toBe("updateAccount");
        });

        // "Accounts exist" and "an account is active" came apart once a storage
        // reset could leave the selection at the sentinel with the accounts still
        // loaded. These actions all operate ON the active account, so the
        // population count was the wrong precondition: UpdateAccount rendered a
        // blank form and DeleteAccountConfirmation reported success for deleting
        // nothing.
        it.each(["updateAccount", "deleteAccountConfirmation", "addBookingType", "addBooking"])(
            "%s stays closed when accounts exist but none is active",
            async (action) => {
                const records = useRecordsStore();
                const runtime = useRuntimeStore();
                const settings = useSettingsStore();
                records.accounts.add(makeAccountDb({cID: 1}));
                settings.activeAccountId = -1;
                const {onIconClick} = useHeaderBarActions(t);

                await onIconClick(clickEventFor(action));

                expect(feedbackInfo).toHaveBeenCalledWith(
                    "views.headerBar.infoTitle",
                    "views.headerBar.messages.noAccount"
                );
                expect(runtime.dialogName).toBeUndefined();
            }
        );

        it.each(["deleteAccountConfirmation", "addBookingType", "addBooking"])(
            "%s opens its dialog once an account is active",
            async (id) => {
                useRecordsStore().accounts.add(makeAccountDb({cID: 1}));
                useSettingsStore().activeAccountId = 1;
                const {onIconClick} = useHeaderBarActions(t);

                await onIconClick(clickEventFor(id));

                expect(feedbackInfo).not.toHaveBeenCalled();
                expect(useRuntimeStore().dialogName).toBe(id);
            }
        );

        it("deleteBookingType needs a booking type, and opens its dialog once there is one", async () => {
            const records = useRecordsStore();
            const runtime = useRuntimeStore();
            records.accounts.add(makeAccountDb({cID: 1}));
            useSettingsStore().activeAccountId = 1;
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("deleteBookingType"));
            expect(feedbackInfo).toHaveBeenCalledWith("views.headerBar.infoTitle", "views.headerBar.messages.noBookingType");
            expect(runtime.dialogName).toBeUndefined();

            records.bookingTypes.add(makeBookingTypeDb({cID: 1}));
            await onIconClick(clickEventFor("deleteBookingType"));
            expect(runtime.dialogName).toBe("deleteBookingType");
        });

        it("rejects a dangling active id pointing at an account that no longer exists", async () => {
            const records = useRecordsStore();
            const runtime = useRuntimeStore();
            const settings = useSettingsStore();
            records.accounts.add(makeAccountDb({cID: 1}));
            settings.activeAccountId = 99;
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("updateAccount"));

            expect(runtime.dialogName).toBeUndefined();
        });

        it("exportDatabase stays gated on ANY account, not on an active one — it exports the whole database", async () => {
            const records = useRecordsStore();
            const runtime = useRuntimeStore();
            const settings = useSettingsStore();
            records.accounts.add(makeAccountDb({cID: 1}));
            settings.activeAccountId = -1;
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("exportDatabase"));

            expect(runtime.dialogName).toBe("exportDatabase");
        });

        it("exportDatabase is gated on having at least one account", async () => {
            const runtime = useRuntimeStore();
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("exportDatabase"));

            expect(feedbackInfo).toHaveBeenCalledWith("views.headerBar.infoTitle", "views.headerBar.messages.noAccount");
            expect(runtime.dialogName).toBeUndefined();
        });
    });

    describe("booking-type-gated actions", () => {
        /** An active account, which both booking-type dialogs now require. */
        const withActiveAccount = () => {
            const records = useRecordsStore();
            const settings = useSettingsStore();
            records.accounts.add(makeAccountDb({cID: 1}));
            settings.activeAccountId = 1;
            return records;
        };

        it("updateBookingType shows a notice when there are no booking types", async () => {
            withActiveAccount();
            const {onIconClick} = useHeaderBarActions(t);
            await onIconClick(clickEventFor("updateBookingType"));

            expect(feedbackInfo).toHaveBeenCalledWith("views.headerBar.infoTitle", "views.headerBar.messages.noBookingType");
        });

        it("updateBookingType opens the dialog once a booking type exists", async () => {
            const records = withActiveAccount();
            const runtime = useRuntimeStore();
            records.bookingTypes.add(makeBookingTypeDb({cID: 1}));
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("updateBookingType"));

            expect(runtime.dialogName).toBe("updateBookingType");
        });

        // Booking types are account-scoped, and the record stores are NOT
        // cleared when activeAccountId falls back to the sentinel — so a bare
        // length test let both dialogs open with no active account, listing the
        // previous account's types. `addBookingType` was migrated to
        // `hasActiveAccount`; these two were left behind on the old predicate.
        it.each(["updateBookingType", "deleteBookingType"])(
            "%s reports the missing ACCOUNT, not the missing booking type, when none is active",
            async (action) => {
                const records = useRecordsStore();
                const runtime = useRuntimeStore();
                const settings = useSettingsStore();
                records.accounts.add(makeAccountDb({cID: 1}));
                // Stale types left loaded from the previously active account.
                records.bookingTypes.add(makeBookingTypeDb({cID: 1}));
                settings.activeAccountId = -1;
                const {onIconClick} = useHeaderBarActions(t);

                await onIconClick(clickEventFor(action));

                expect(feedbackInfo).toHaveBeenCalledWith(
                    "views.headerBar.infoTitle",
                    "views.headerBar.messages.noAccount"
                );
                expect(runtime.dialogName).toBeUndefined();
            }
        );

        // `updateStock` is a row-level action reached from a stock's DotMenu,
        // never from a header icon. It used to open the dialog from this table,
        // which would have loaded whatever `runtime.activeId` held — including a
        // booking id, since useMenu.executeAction writes it for any row action.
        it("updateStock is inert from the header bar, so it cannot act on a stale activeId", async () => {
            const runtime = useRuntimeStore();
            runtime.activeId = 42;
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("updateStock"));

            expect(runtime.dialogName).toBeUndefined();
        });
    });

    describe("fadeInStock", () => {
        it("shows a notice when there are no faded-out (passive) stocks", async () => {
            const {onIconClick} = useHeaderBarActions(t);
            await onIconClick(clickEventFor("fadeInStock"));

            expect(feedbackInfo).toHaveBeenCalledWith("views.headerBar.infoTitle", "views.headerBar.messages.noCompany");
        });

        it("opens the dialog when at least one passive stock exists", async () => {
            const records = useRecordsStore();
            const runtime = useRuntimeStore();
            records.stocks.add(makeStockDb({cID: 1, cFadeOut: 1}));
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("fadeInStock"));

            expect(runtime.dialogName).toBe("fadeInStock");
        });
    });

    describe("showAccounting", () => {
        it("shows a notice when there are no bookings yet", async () => {
            const {onIconClick} = useHeaderBarActions(t);
            await onIconClick(clickEventFor("showAccounting"));

            expect(feedbackInfo).toHaveBeenCalledWith("views.headerBar.infoTitle", "views.headerBar.messages.noBooking");
        });

        it("opens the (non-modal) accounting dialog once a booking exists", async () => {
            const records = useRecordsStore();
            const runtime = useRuntimeStore();
            records.bookings.add(makeBookingDb({cID: 1}));
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("showAccounting"));

            expect(runtime.dialogName).toBe("showAccounting");
            expect(runtime.dialogOk).toBe(false);
        });
    });

    describe("navigation and settings", () => {
        it("setting opens the browser's options page", async () => {
            const {onIconClick} = useHeaderBarActions(t);
            await onIconClick(clickEventFor("setting"));

            expect(openOptionsPage).toHaveBeenCalledTimes(1);
        });

        it("importDatabase always opens the dialog, with no gating", async () => {
            const runtime = useRuntimeStore();
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("importDatabase"));

            expect(runtime.dialogName).toBe("importDatabase");
        });
    });

    describe("updateQuote", () => {
        it("clears the fetch cache, refreshes online data, and resets loading flags on success", async () => {
            const runtime = useRuntimeStore();
            const {onIconClick} = useHeaderBarActions(t);

            await onIconClick(clickEventFor("updateQuote"));

            expect(clearCache).toHaveBeenCalledTimes(1);
            expect(runtime.isStockLoading).toBe(false);
            expect(runtime.isDownloading).toBe(false);
            expect(feedbackError).not.toHaveBeenCalled();
        });

        const setupDollarStock = () => {
            useRecordsStore().accounts.add(makeAccountDb({cID: 1, cCurrency: "EUR"}));
            useSettingsStore().activeAccountId = 1;
            useRecordsStore().stocks.add(makeStockDb({cID: 5, cISIN: "US0378331005", cAccountNumberID: 1, cFadeOut: 0}));
            const runtime = useRuntimeStore();
            runtime.curUsd = 1.1;
            runtime.curEur = 1;
            fetchMinRateMaxData.mockResolvedValue({
                data: [{id: 5, isin: "US0378331005", min: "113", rate: "113", max: "113", cur: "USD"}],
                failedIsins: []
            });
            return runtime;
        };

        it("converts the new prices with the current rate, not the one from the start", async () => {
            const runtime = setupDollarStock();
            updateExchangeRates.mockImplementationOnce(async () => {
                runtime.curUsd = 1.13;
            });

            await useHeaderBarActions(t).onIconClick(clickEventFor("updateQuote"));

            expect(useRecordsStore().stocks.getById(5)?.mValue).toBeCloseTo(100, 6);
        });

        it("leaves the rates to a load that is already running", async () => {
            const runtime = setupDollarStock();
            runtime.areRatesPending = true;

            const done = useHeaderBarActions(t).onIconClick(clickEventFor("updateQuote"));
            runtime.areRatesPending = false;
            await done;

            expect(updateExchangeRates).not.toHaveBeenCalled();
            expect(fetchMinRateMaxData).toHaveBeenCalledTimes(1);
        });

        it("loads the quotes once when clicked again while the rates load", async () => {
            setupDollarStock();
            const first = Promise.withResolvers<void>();
            updateExchangeRates.mockReturnValueOnce(first.promise);
            const {onIconClick} = useHeaderBarActions(t);

            const superseded = onIconClick(clickEventFor("updateQuote"));
            await onIconClick(clickEventFor("updateQuote"));
            first.resolve();
            await superseded;

            expect(fetchMinRateMaxData).toHaveBeenCalledTimes(1);
            expect(useRuntimeStore().isDownloading).toBe(false);
        });
    });

    describe("failures", () => {
        it("reports an action that fails, naming it", async () => {
            const failure = new Error("no options page");
            openOptionsPage.mockRejectedValueOnce(failure);

            await useHeaderBarActions(t).onIconClick(clickEventFor("setting"));

            expect(feedbackError).toHaveBeenCalledWith(
                "views.headerBar.infoTitle", failure, {data: {context: "setting"}}
            );
        });

        it("reports a failed update of the quotes, and stops the loading display", async () => {
            updateExchangeRates.mockRejectedValueOnce(new Error("offline"));

            await useHeaderBarActions(t).onIconClick(clickEventFor("updateQuote"));

            expect(feedbackError).toHaveBeenCalledTimes(1);
            expect(useRuntimeStore().isDownloading).toBe(false);
            expect(useRuntimeStore().isStockLoading).toBe(false);
        });
    });

    it("deleteAccount asks for confirmation first, and only with an active account", async () => {
        const {onIconClick} = useHeaderBarActions(t);
        await onIconClick(clickEventFor("deleteAccount"));
        expect(feedbackInfo).toHaveBeenCalledWith("views.headerBar.infoTitle", "views.headerBar.messages.noAccount");
        expect(useRuntimeStore().dialogVisibility).toBe(false);

        useRecordsStore().accounts.add(makeAccountDb({cID: 1}));
        useSettingsStore().activeAccountId = 1;
        await onIconClick(clickEventFor("deleteAccount"));
        expect(useRuntimeStore().dialogName).toBe("deleteAccountConfirmation");
    });

    // They need a row, and the header has none: `activeId` is whatever row was used last.
    it.each(["updateBooking", "deleteBooking", "deleteStock", "showDividend", "openLink"])(
        "%s does nothing from the header bar", async (id) => {
            useRuntimeStore().activeId = 5;

            await useHeaderBarActions(t).onIconClick(clickEventFor(id));

            expect(useRuntimeStore().dialogVisibility).toBe(false);
            expect(feedbackInfo).not.toHaveBeenCalled();
        });
});
