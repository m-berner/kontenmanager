/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Starts the installed Firefox, headless and with a throwaway profile, and
 * controls it over Marionette, the remote protocol built into Firefox. No
 * further package is needed; Playwright's own Firefox cannot install an .xpi.
 */

import {type ChildProcess, spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {type AddressInfo, createConnection, createServer, type Socket} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";

const START_TIMEOUT_MS = 60_000;

const PREFS: Record<string, string | number | boolean> = {
    "marionette.port": 0, // any free one; Firefox writes it into the profile
    "datareporting.policy.dataSubmissionEnabled": false,
    "app.update.enabled": false
};

/**
 * A proxy that accepts every connection and never answers. So no website is
 * contacted, and the app must cope with the worst kind of network: requests
 * that neither succeed nor fail until they time out. Pages on this computer
 * bypass a proxy.
 */
async function startSilentNetwork(): Promise<{ prefs: Record<string, string | number>; close: () => void }> {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => undefined);
        socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const {port} = server.address() as AddressInfo;
    return {
        prefs: {
            "network.proxy.type": 1,
            "network.proxy.http": "127.0.0.1",
            "network.proxy.http_port": port,
            "network.proxy.ssl": "127.0.0.1",
            "network.proxy.ssl_port": port
        },
        close: () => {
            server.close();
            for (const socket of sockets) socket.destroy();
        }
    };
}

/** The Firefox to use: `FIREFOX_BIN`, or the usual place on this system. */
function findFirefox(): string {
    if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
    if (process.platform === "linux") return "firefox";
    const candidates = process.platform === "darwin"
        ? ["/Applications/Firefox.app/Contents/MacOS/firefox"]
        : [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
            .filter((dir) => dir !== undefined)
            .map((dir) => join(dir, "Mozilla Firefox", "firefox.exe"));
    const found = candidates.find((path) => existsSync(path));
    if (!found) throw new Error("Firefox not found. Set FIREFOX_BIN to its path.");
    return found;
}

/** Marionette's wire format: `<length>:<json>`; a reply is `[1, id, error, result]`. */
class Marionette {
    private buffer = Buffer.alloc(0);
    private nextId = 0;
    private readonly pending = new Map<number, { resolve: (_v: unknown) => void; reject: (_e: Error) => void }>();

    constructor(private readonly socket: Socket) {
        socket.on("data", (chunk: Buffer) => this.receive(chunk));
        socket.on("error", (err) => this.failAll(err));
        socket.on("close", () => this.failAll(new Error("Firefox closed the connection")));
    }

    send<T>(name: string, params: Record<string, unknown> = {}): Promise<T> {
        const id = ++this.nextId;
        const body = Buffer.from(JSON.stringify([0, id, name, params]));
        return new Promise<T>((resolve, reject) => {
            this.pending.set(id, {resolve: resolve as (_v: unknown) => void, reject});
            this.socket.write(Buffer.concat([Buffer.from(`${body.length}:`), body]));
        });
    }

    private receive(chunk: Buffer): void {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        for (;;) {
            const colon = this.buffer.indexOf(":");
            if (colon < 0) return;
            const end = colon + 1 + Number(this.buffer.toString("latin1", 0, colon));
            if (this.buffer.length < end) return;
            const message = JSON.parse(this.buffer.toString("utf8", colon + 1, end)) as unknown;
            this.buffer = this.buffer.subarray(end);
            if (!Array.isArray(message)) continue; // the greeting

            const [, id, error, result] = message as [number, number, { message: string } | null, unknown];
            const waiting = this.pending.get(id);
            this.pending.delete(id);
            if (error) waiting?.reject(new Error(error.message));
            else waiting?.resolve(result);
        }
    }

    private failAll(err: Error): void {
        for (const {reject} of this.pending.values()) reject(err);
        this.pending.clear();
    }
}

export type Firefox = {
    /**
     * Runs an async function body in Firefox's own (privileged) context and
     * returns its JSON-serializable result. `window`, `gBrowser` and `args`
     * are available in it.
     */
    run: <T>(_body: string, ..._args: unknown[]) => Promise<T>;
    /** Runs an async function body inside the page of the tab whose address contains `urlPart`. */
    runInPage: <T>(_urlPart: string, _body: string) => Promise<T>;
    quit: () => Promise<void>;
};

async function connect(profile: string, process: ChildProcess): Promise<Socket> {
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const port = Number(await readFile(join(profile, "MarionetteActivePort"), "utf8").catch(() => ""));
        if (port > 0) {
            return new Promise((resolve, reject) => {
                const socket = createConnection({host: "127.0.0.1", port}, () => resolve(socket));
                socket.once("error", reject);
            });
        }
        await sleep(100);
    }
    throw new Error(`Firefox did not start (exit code ${process.exitCode})`);
}

/** Starts Firefox and installs the .xpi temporarily, as "Load Temporary Add-on" does (it is unsigned). */
export async function startFirefoxWith(xpi: string): Promise<Firefox> {
    const network = await startSilentNetwork();
    const binary = findFirefox();
    const profile = await mkdtemp(join(tmpdir(), "kontenmanager-test-"));
    await writeFile(
        join(profile, "user.js"),
        Object.entries({...PREFS, ...network.prefs}).map(([key, value]) => `user_pref("${key}", ${JSON.stringify(value)});\n`).join("")
    );

    const child = spawn(
        binary,
        ["--headless", "--no-remote", "--marionette", "--profile", profile],
        // Lets `run` use Firefox's privileged context; ordinary pages stay sandboxed.
        {stdio: "ignore", env: {...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1"}}
    );
    // Without a listener, a missing binary would crash the test run.
    const spawnFailed = new Promise<never>((_resolve, reject) => child.once("error", reject));

    let client: Marionette | undefined;
    const quit = async (): Promise<void> => {
        const exited = new Promise<void>((resolve) => {
            if (child.exitCode !== null || child.pid === undefined) resolve();
            else child.once("exit", () => resolve());
        });
        await client?.send("Marionette:Quit", {flags: ["eForceQuit"]}).catch(() => undefined);
        await Promise.race([exited, sleep(client ? 10_000 : 0)]);
        if (child.exitCode === null) child.kill();
        network.close();
        await rm(profile, {recursive: true, force: true, maxRetries: 20, retryDelay: 250});
    };

    try {
        client = new Marionette(await Promise.race([connect(profile, child), spawnFailed]));
        await client.send("WebDriver:NewSession");
        await client.send("WebDriver:SetTimeouts", {script: 40_000});
        await client.send("Addon:Install", {path: xpi, temporary: true});
        await client.send("Marionette:SetContext", {value: "chrome"});
    } catch (err) {
        await quit();
        throw err;
    }

    const session = client;
    const execute = async <T>(setup: string, body: string, args: unknown[], sandbox: string): Promise<T> => {
        const {value} = await session.send<{ value: { ok?: T; error?: string } }>("WebDriver:ExecuteAsyncScript", {
            script: `const done = arguments[arguments.length - 1];
                const args = arguments[0];
                ${setup}
                (async () => {${body}})().then((ok) => done({ok}), (e) => done({error: String(e)}));`,
            args: [args],
            sandbox,
            newSandbox: true
        });
        if (value.error !== undefined) throw new Error(value.error);
        return value.ok as T;
    };

    return {
        quit,
        run: (body, ...args) => execute(
            `const window = Services.wm.getMostRecentWindow("navigator:browser");
             const {gBrowser} = window;`,
            body, args, "system"
        ),
        runInPage: async (urlPart, body) => {
            await session.send("Marionette:SetContext", {value: "content"});
            try {
                for (const handle of await session.send<string[]>("WebDriver:GetWindowHandles")) {
                    // focus: false, or looking would bring that tab to the front.
                    await session.send("WebDriver:SwitchToWindow", {handle, focus: false});
                    const {value: url} = await session.send<{ value: string }>("WebDriver:GetCurrentURL");
                    if (url.includes(urlPart)) return await execute("", body, [], "default");
                }
                throw new Error(`No tab shows ${urlPart}`);
            } finally {
                await session.send("Marionette:SetContext", {value: "chrome"});
            }
        }
    };
}
