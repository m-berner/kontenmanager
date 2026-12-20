/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it, vi} from "vitest";

import {useConnectionStatus} from "@/adapters/ui/composables/useConnectionStatus";

function deferred<T>() {
    let resolve!: (_v: T) => void;
    let reject!: (_e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return {promise, resolve, reject};
}

function setup(fetchIsOk = vi.fn().mockResolvedValue(true)) {
    const events = new EventTarget();
    const status = useConnectionStatus({t: (k) => k, fetchIsOk, events: events as unknown as Window});
    const fire = (type: "online" | "offline") => events.dispatchEvent(new Event(type));
    return {status, fetchIsOk, fire};
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("useConnectionStatus", () => {
    it("starts as checking, with the quiet look", () => {
        const {status} = setup();

        expect(status.state.value).toBe("checking");
        expect(status.icon.value).toBe("$connectionChecking");
        expect(status.color.value).toBeUndefined();
        expect(status.label.value).toBe("views.titleBar.connection.checking");
    });

    it("reports online when the probe succeeds", async () => {
        const {status} = setup();

        status.start();
        await settle();

        expect(status.state.value).toBe("online");
        expect(status.icon.value).toBe("$connectionOnline");
        expect(status.color.value).toBe("black");
        expect(status.label.value).toBe("views.titleBar.connection.online");
    });

    it.each([
        ["answers false", vi.fn().mockResolvedValue(false)],
        ["throws", vi.fn().mockRejectedValue(new Error("network"))]
    ])("reports offline when the probe %s", async (_label, fetchIsOk) => {
        const {status} = setup(fetchIsOk);

        status.start();
        await settle();

        expect(status.state.value).toBe("offline");
        expect(status.color.value).toBe("warning");
        expect(status.label.value).toBe("views.titleBar.connection.offline");
    });

    it("goes offline at once on the browser's offline event, and a late probe answer cannot undo it", async () => {
        const pending = deferred<boolean>();
        const {status, fire} = setup(vi.fn(() => pending.promise));

        status.start();
        fire("offline");
        pending.resolve(true);
        await settle();

        expect(status.state.value).toBe("offline");
    });

    it("aborts the running probe when going offline", async () => {
        let signal: AbortSignal | undefined;
        const {status, fire} = setup(vi.fn((options?: { signal?: AbortSignal }) => {
            signal = options?.signal;
            return new Promise<boolean>(() => undefined);
        }));

        status.start();
        fire("offline");

        expect(signal?.aborted).toBe(true);
    });

    it("probes again when the browser comes back online", async () => {
        const fetchIsOk = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const {status, fire} = setup(fetchIsOk);

        status.start();
        await settle();
        expect(status.state.value).toBe("offline");

        fire("online");
        await settle();

        expect(fetchIsOk).toHaveBeenCalledTimes(2);
        expect(status.state.value).toBe("online");
    });

    it("keeps only the newest probe's answer", async () => {
        const first = deferred<boolean>();
        const fetchIsOk = vi.fn()
            .mockImplementationOnce(() => first.promise)
            .mockResolvedValueOnce(true);
        const {status, fire} = setup(fetchIsOk);

        status.start();
        fire("online");
        await settle();
        first.reject(new Error("aborted"));
        await settle();

        expect(status.state.value).toBe("online");
    });

    it("stops listening and aborts the probe on stop", async () => {
        let signal: AbortSignal | undefined;
        const fetchIsOk = vi.fn((options?: { signal?: AbortSignal }) => {
            signal = options?.signal;
            return new Promise<boolean>(() => undefined);
        });
        const {status, fire} = setup(fetchIsOk);

        status.start();
        status.stop();
        fire("online");

        expect(signal?.aborted).toBe(true);
        expect(fetchIsOk).toHaveBeenCalledTimes(1);
    });
});
