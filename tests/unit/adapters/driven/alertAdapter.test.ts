/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createAlertAdapter} from "@/adapters/driven/alertAdapter";
import type {AlertSink} from "@/adapters/driven/alertAdapter";
import {appError, ERROR_DEFINITIONS} from "@/domain/errors";
import {ERROR_CATEGORY} from "@/domain/constants";
import * as utils from "@/domain/utils/utils";

describe("AlertAdapter", () => {
    let adapter: ReturnType<typeof createAlertAdapter>;
    let sink: {
        success: ReturnType<typeof vi.fn>;
        info: ReturnType<typeof vi.fn>;
        warning: ReturnType<typeof vi.fn>;
        error: ReturnType<typeof vi.fn>;
        confirm: ReturnType<typeof vi.fn>;
    };
    const sinkFactory = (): AlertSink => sink as unknown as AlertSink;

    beforeEach(() => {
        adapter = createAlertAdapter();
        sink = {
            success: vi.fn().mockReturnValue(0),
            info: vi.fn().mockReturnValue(1),
            warning: vi.fn().mockReturnValue(2),
            error: vi.fn().mockReturnValue(3),
            confirm: vi.fn().mockResolvedValue(true)
        };
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("does nothing and returns void when no sink is configured", async () => {
        const result = await adapter.feedbackInfo("Title", "message");
        expect(result).toBeUndefined();
    });

    it("forwards feedbackSuccess to the sink with the default success duration", async () => {
        adapter.configureAlertSink(sinkFactory);

        const result = await adapter.feedbackSuccess("Title", "message");

        expect(sink.success).toHaveBeenCalledWith("Title", "message", 4000);
        expect(result).toBe(0);
    });

    it("forwards feedbackInfo to the sink with the default info duration", async () => {
        adapter.configureAlertSink(sinkFactory);

        const result = await adapter.feedbackInfo("Title", "message");

        expect(sink.info).toHaveBeenCalledWith("Title", "message", 4000);
        expect(result).toBe(1);
    });

    // A string `data` used to be spread into the log record, one key per
    // character ({0: "d", 1: "e", ...}); a non-plain value is kept whole.
    it("logs a non-object feedbackError `data` whole instead of spreading it", async () => {
        const logSpy = vi.spyOn(utils, "log").mockImplementation(() => undefined);
        await adapter.feedbackError("Title", "message", {data: "deleteBooking"});
        const record = logSpy.mock.calls.find(([msg]) => msg.startsWith("SERVICES alert Title"))?.[1];
        logSpy.mockRestore();
        expect(record).toMatchObject({data: "deleteBooking"});
        expect(record).not.toHaveProperty("0");
    });

    it("forwards feedbackError to the sink with a null (persistent) default duration", async () => {
        adapter.configureAlertSink(sinkFactory);

        await adapter.feedbackError("Title", "message", {});

        expect(sink.error).toHaveBeenCalledWith("Title", "message", null);
    });

    it("respects an explicit duration override", async () => {
        adapter.configureAlertSink(sinkFactory);

        await adapter.feedbackError("Title", "message", {duration: 999});

        expect(sink.error).toHaveBeenCalledWith("Title", "message", 999);
    });

    // All three helpers resolve the duration through one shared function, and it
    // must treat an explicit `null` as "do not auto-dismiss" rather than as
    // "absent". `app.ts`'s database-versionchange notice passes exactly that to
    // `feedbackInfo`, deliberately, because the app is read-only from that point
    // and the message has to stay on screen. `feedbackError` used to resolve this
    // with `??`, which agreed only because its own default is `null` too.
    it.each([
        ["success", (a: typeof adapter) => a.feedbackSuccess("T", "m", {duration: null})],
        ["info", (a: typeof adapter) => a.feedbackInfo("T", "m", {duration: null})],
        ["warning", (a: typeof adapter) => a.feedbackWarning("T", "m", {duration: null})],
        ["error", (a: typeof adapter) => a.feedbackError("T", "m", {duration: null})]
    ])("keeps an explicit null duration on feedback%s", async (kind, call) => {
        adapter.configureAlertSink(sinkFactory);

        await call(adapter);

        expect(sink[kind as "success" | "info" | "warning" | "error"]).toHaveBeenCalledWith("T", "m", null);
    });

    it("resolves the confirmation result from the sink", async () => {
        adapter.configureAlertSink(sinkFactory);

        const result = await adapter.feedbackConfirm("Title", "message");

        expect(result).toBe(true);
        expect(sink.confirm).toHaveBeenCalled();
    });

    // A confirmation is a request for input, not a fire-and-forget notification.
    // Rate-limiting it returned `undefined`, and every caller coerces that to a
    // boolean (`!!(await feedbackConfirm(...))`) — so a suppressed dialog was
    // indistinguishable from the user pressing Cancel, silently aborting an
    // import/export within the 1.5s window. Re-entrance is handled one layer
    // down: alerts.confirm() rejects when a dialog is already open.
    it("does NOT rate-limit a repeated identical confirmation", async () => {
        adapter.configureAlertSink(sinkFactory);

        const first = await adapter.feedbackConfirm("Title", "message");
        const second = await adapter.feedbackConfirm("Title", "message");

        expect(sink.confirm).toHaveBeenCalledTimes(2);
        expect(first).toBe(true);
        // Crucially not `undefined`, which callers would read as "user declined".
        expect(second).toBe(true);
    });

    it("still returns the user's actual answer on a repeated confirmation", async () => {
        adapter.configureAlertSink(sinkFactory);
        sink.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

        expect(await adapter.feedbackConfirm("Title", "message")).toBe(true);
        expect(await adapter.feedbackConfirm("Title", "message")).toBe(false);
    });

    it("suppresses a repeated identical alert within the default rate-limit window", async () => {
        vi.useFakeTimers();
        adapter.configureAlertSink(sinkFactory);

        const first = await adapter.feedbackInfo("Title", "message");
        const second = await adapter.feedbackInfo("Title", "message");

        expect(first).toBe(1);
        expect(second).toBeUndefined();
        expect(sink.info).toHaveBeenCalledTimes(1);
    });

    it("allows a repeated alert once the rate-limit window elapses", async () => {
        vi.useFakeTimers();
        adapter.configureAlertSink(sinkFactory);

        await adapter.feedbackInfo("Title", "message");
        vi.advanceTimersByTime(1500);
        await adapter.feedbackInfo("Title", "message");

        expect(sink.info).toHaveBeenCalledTimes(2);
    });

    it("does not rate-limit distinct titles/messages", async () => {
        adapter.configureAlertSink(sinkFactory);

        await adapter.feedbackInfo("Title A", "message");
        await adapter.feedbackInfo("Title B", "message");

        expect(sink.info).toHaveBeenCalledTimes(2);
    });

    it("bypasses rate limiting entirely when rateLimitMs is 0", async () => {
        adapter.configureAlertSink(sinkFactory);

        await adapter.feedbackInfo("Title", "message", {rateLimitMs: 0});
        await adapter.feedbackInfo("Title", "message", {rateLimitMs: 0});

        expect(sink.info).toHaveBeenCalledTimes(2);
    });

    it("stays a safe no-op if the configured sink factory throws", async () => {
        adapter.configureAlertSink(() => {
            throw new Error("sink unavailable");
        });

        await expect(adapter.feedbackInfo("Title", "message")).resolves.toBeUndefined();
    });

    it("normalizes a plain Error into 'name\\nmessage'", async () => {
        adapter.configureAlertSink(sinkFactory);

        await adapter.feedbackInfo("Title", new Error("boom"));

        expect(sink.info).toHaveBeenCalledWith("Title", "Error\nboom", 4000);
    });

    // The category is an internal English word, not text for the user.
    it("shows an AppError's message without its category", async () => {
        adapter.configureAlertSink(sinkFactory);
        const err = appError(ERROR_DEFINITIONS.UTILS.C.CODE, ERROR_CATEGORY.VALIDATION, false);

        await adapter.feedbackInfo("Title", err);

        expect(sink.info).toHaveBeenCalledWith("Title", err.message, 4000);
    });

    it("logs an AppError's category", async () => {
        adapter.configureAlertSink(sinkFactory);
        const err = appError(ERROR_DEFINITIONS.UTILS.C.CODE, ERROR_CATEGORY.VALIDATION, false);

        const logSpy = vi.spyOn(utils, "log").mockImplementation(() => undefined);

        await adapter.feedbackError("Title", err, {data: "ADD_BOOKING"});
        const record = logSpy.mock.calls.find(([msg]) => msg.startsWith("SERVICES alert Title"))?.[1];
        logSpy.mockRestore();

        expect(record).toMatchObject({category: ERROR_CATEGORY.VALIDATION, data: "ADD_BOOKING"});
        expect(sink.error).toHaveBeenCalledWith("Title", err.message, null);
    });

    it("normalizes an array of strings by joining with newlines", async () => {
        adapter.configureAlertSink(sinkFactory);

        await adapter.feedbackInfo("Title", ["line one", "line two"]);

        expect(sink.info).toHaveBeenCalledWith("Title", "line one\nline two", 4000);
    });

    it("falls back to 'Unknown error' for an unrecognized error shape", async () => {
        adapter.configureAlertSink(sinkFactory);

        await adapter.feedbackInfo("Title", {weird: true});

        expect(sink.info).toHaveBeenCalledWith("Title", "Unknown error", 4000);
    });

    it("shows a repeated message again after the clock was set back", async () => {
        vi.useFakeTimers();
        adapter.configureAlertSink(sinkFactory);
        await adapter.feedbackError("Title", "failed", {});

        vi.setSystemTime(Date.now() - 3_600_000);
        await adapter.feedbackError("Title", "failed", {});

        expect(sink.error).toHaveBeenCalledTimes(2);
    });

    it("forwards feedbackWarning to the sink", async () => {
        adapter.configureAlertSink(sinkFactory);
        expect(await adapter.feedbackWarning("Title", "careful", {duration: 7})).toBe(2);
        expect(sink.warning).toHaveBeenCalledWith("Title", "careful", 7);
    });

    // Resolving instead would read as "the user said no", and an import or a deletion would silently not happen.
    it.each([
        ["is missing", undefined],
        ["cannot be created", () => {
            throw new Error("no pinia");
        }]
    ])("feedbackConfirm rejects when the sink %s", async (_name, factory) => {
        if (factory) adapter.configureAlertSink(factory as never);

        await expect(adapter.feedbackConfirm("Title", "sure?"))
            .rejects.toMatchObject({code: ERROR_DEFINITIONS.STORES.ALERTS.SINK_UNAVAILABLE.CODE});
    });
});
