/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import {createFetchAdapter, parseOnvistaDates, sanitizeArdDetailUrlFromOnclick} from "@/adapters/driven/fetchAdapter";
import {fetchTextNoCache} from "@/adapters/driven/fetch/httpClient";
import {isAppError} from "@/domain/errors";
import {BROWSER_STORAGE, CACHE_POLICY} from "@/domain/constants";

describe("FetchService", () => {
    const fetchAdapter = createFetchAdapter();

    beforeAll(() => {
        vi.stubGlobal("browser", {
            i18n: {
                getMessage: (key: string) => key
            }
        });
    });

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        fetchAdapter.clearCache();
    });

    describe("fetchTextNoCache retries and timeout", () => {
        it("should return response immediately when request succeeds", async () => {
            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValue(new Response("ok", {status: 200}));

            const result = await fetchTextNoCache("https://example.test");

            expect(result.text).toBe("ok");
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("should retry for retryable status codes", async () => {
            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValueOnce(new Response("fail", {status: 500}))
                .mockResolvedValueOnce(new Response("ok", {status: 200}));

            const result = await fetchTextNoCache("https://example.test");

            expect(result.text).toBe("ok");
            expect(fetchMock).toHaveBeenCalledTimes(2);
        });

        it("should throw AppError for non-retryable failures", async () => {
            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValue(new Response("missing", {status: 404}));

            await expect(
                fetchTextNoCache("https://example.test")
            ).rejects.toSatisfy(isAppError);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("should enforce timeout even when caller provides an AbortSignal", async () => {
            vi.useFakeTimers();

            const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
                const signal = init?.signal as AbortSignal | undefined;

                // Simulate a request that never completes unless aborted.
                return new Promise((_resolve, reject) => {
                    if (!signal) {
                        reject(new Error("expected abortable fetch"));
                        return;
                    }

                    if (signal.aborted) {
                        reject(signal.reason ?? new Error("AbortError"));
                        return;
                    }

                    signal.addEventListener(
                        "abort",
                        () => reject(signal.reason ?? new Error("AbortError")),
                        {once: true}
                    );
                }) as unknown as Promise<Response>;
            });

            const caller = new AbortController();

            const promise = fetchTextNoCache("https://example.test", {signal: caller.signal});
            // Attach the rejection handler immediately to avoid unhandledRejection
            // warnings while we advance fake timers.
            const assertion = expect(promise).rejects.toSatisfy(isAppError);

            // Comfortably past the 30 s internal timeout.
            await vi.advanceTimersByTimeAsync(33_000);

            await assertion;

            // ONE attempt, not three.
            //
            // The 30 s timeout is a budget for the whole call: a single
            // AbortController and timer are created before the retry loop and
            // shared by every attempt. Once it fires the signal stays aborted
            // permanently. So attempts 2 and 3 could only call fetch() with an
            // already-aborted signal (instant AbortError) while delay() returned
            // immediately via its own aborted-signal fast path — three calls,
            // two of which could never succeed, before throwing the timeout
            // error anyway. fetchAndRead now breaks out as soon as the abort
            // reason is its own timeout.
            //
            // The assertion this test is named for — that the internal timeout
            // still fires and rejects with an AppError even though the caller
            // supplied its own signal — is unchanged above.
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("should not retry when caller aborts the request", async () => {
            const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
                const signal = init?.signal as AbortSignal | undefined;
                return new Promise((_resolve, reject) => {
                    if (!signal) {
                        reject(new Error("expected abortable fetch"));
                        return;
                    }
                    if (signal.aborted) {
                        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
                        return;
                    }
                    signal.addEventListener(
                        "abort",
                        () => reject(signal.reason ?? new DOMException("Aborted", "AbortError")),
                        {once: true}
                    );
                }) as unknown as Promise<Response>;
            });

            const controller = new AbortController();
            controller.abort(new DOMException("Aborted", "AbortError"));

            await expect(
                fetchTextNoCache("https://example.test", {signal: controller.signal})
            ).rejects.toBeTruthy();

            // No attempt at all: the per-host slot is refused before the
            // network call when the signal is already aborted.
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe("fetchWithCache", () => {
        it("should return cached response for repeated key within ttl", async () => {
            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValue(new Response("cached", {status: 200}));

            const first = await fetchAdapter.fetchWithCache(
                "https://example.test/data"
            );
            const second = await fetchAdapter.fetchWithCache(
                "https://example.test/data"
            );

            expect(first).toBe("cached");
            expect(second).toBe("cached");
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("should refresh cached entry after ttl expires", async () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));

            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValueOnce(new Response("first", {status: 200}))
                .mockResolvedValueOnce(new Response("second", {status: 200}));

            const first = await fetchAdapter.fetchWithCache(
                "https://example.test/data",
                1_000
            );

            vi.setSystemTime(new Date("2026-01-01T00:00:00.500Z"));
            const second = await fetchAdapter.fetchWithCache(
                "https://example.test/data",
                1_000
            );

            vi.setSystemTime(new Date("2026-01-01T00:00:02.000Z"));
            const third = await fetchAdapter.fetchWithCache(
                "https://example.test/data",
                1_000
            );

            expect(first).toBe("first");
            expect(second).toBe("first");
            expect(third).toBe("second");
            expect(fetchMock).toHaveBeenCalledTimes(2);
        });
    });

    describe("fetchIsOk", () => {
        it("should report online when the endpoint answers with a rejection status", async () => {
            // The regression this exists for: finanzen.net, the probe's first
            // target, answered the extension's fetch with Akamai's
            // bot-protection 403 on every path.
            // The probe used to read `response.ok` through the retrying client, so
            // a reachable-but-unwelcoming server was indistinguishable from a
            // dead network and TitleBar showed "disconnected" for the whole
            // session. A 403 came back over the wire — that is connectivity.
            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValue(new Response("forbidden", {status: 403}));

            await expect(fetchAdapter.fetchIsOk()).resolves.toBe(true);
            // One attempt only: there is nothing for a retry ladder to improve.
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(fetchMock.mock.calls[0]?.[0]).toBe("https://www.wallstreet-online.de");
            expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({method: "HEAD"});
        });

        it("should report offline when the request cannot complete", async () => {
            vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("network error"));

            await expect(fetchAdapter.fetchIsOk()).resolves.toBe(false);
        });

        it("should report offline without a request when the OS reports no network", async () => {
            const fetchMock = vi.spyOn(globalThis, "fetch");
            vi.spyOn(globalThis.navigator, "onLine", "get").mockReturnValue(false);

            await expect(fetchAdapter.fetchIsOk()).resolves.toBe(false);
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it("should report offline when the caller aborts", async () => {
            vi.spyOn(globalThis, "fetch").mockImplementation(
                (_input, init) =>
                    new Promise((_resolve, reject) => {
                        init?.signal?.addEventListener(
                            "abort",
                            () => reject(new DOMException("aborted", "AbortError")),
                            {once: true}
                        );
                    })
            );

            const controller = new AbortController();
            const pending = fetchAdapter.fetchIsOk({signal: controller.signal});
            controller.abort();

            await expect(pending).resolves.toBe(false);
        });
    });

    describe("validation and guards", () => {
        it("should throw AppError when parsing empty HTML", async () => {
            await expect(fetchAdapter.parseHTML("")).rejects.toSatisfy(isAppError);
        });

        it("should throw AppError for invalid ISIN in fetchCompanyData", async () => {
            await expect(fetchAdapter.fetchCompanyData("SHORT")).rejects.toSatisfy(
                isAppError
            );
        });

        it("should return empty list for empty online storage", async () => {
            const getStorage = vi.fn();

            const result = await fetchAdapter.fetchMinRateMaxData([], getStorage);

            expect(result.data).toEqual([]);
            expect(getStorage).not.toHaveBeenCalled();
        });

        it("should throw AppError when configured service is unknown", async () => {
            const getStorage = vi.fn(async () => ({
                [BROWSER_STORAGE.SERVICE.key]: "unknown"
            }));

            await expect(
                fetchAdapter.fetchMinRateMaxData(
                    [{id: 1, isin: "US0378331005", min: "0", rate: "0", max: "0", cur: "USD"}],
                    getStorage
                )
            ).rejects.toSatisfy(isAppError);
        });
    });

    describe("ARD detail URL sanitization", () => {
        it("should accept a relative tagesschau detail URL in onclick", () => {
            const onclick =
                "document.location='/wirtschaft/boersenkurse/aktien/irgendwas-123.html';";
            expect(sanitizeArdDetailUrlFromOnclick(onclick))
                .toBe("https://www.tagesschau.de/wirtschaft/boersenkurse/aktien/irgendwas-123.html");
        });

        it("should accept an absolute tagesschau detail URL in onclick", () => {
            const onclick =
                "document.location=\"https://www.tagesschau.de/wirtschaft/boersenkurse/aktien/abc-123.html\";";
            expect(sanitizeArdDetailUrlFromOnclick(onclick))
                .toBe("https://www.tagesschau.de/wirtschaft/boersenkurse/aktien/abc-123.html");
        });

        it("should reject non-https schemes", () => {
            const onclick =
                "document.location='http://www.tagesschau.de/wirtschaft/boersenkurse/aktien/abc.html';";
            expect(sanitizeArdDetailUrlFromOnclick(onclick)).toBeNull();
        });

        it("should reject unexpected hosts", () => {
            const onclick =
                "document.location='https://evil.example/wirtschaft/boersenkurse/aktien/abc.html';";
            expect(sanitizeArdDetailUrlFromOnclick(onclick)).toBeNull();
        });

        it("should reject unexpected paths", () => {
            const onclick =
                "document.location='https://www.tagesschau.de/other/path';";
            expect(sanitizeArdDetailUrlFromOnclick(onclick)).toBeNull();
        });

        it("should reject JavaScript URLs", () => {
            const onclick =
                "document.location='javascript:alert(1)';";
            expect(sanitizeArdDetailUrlFromOnclick(onclick)).toBeNull();
        });
    });

    describe("fetchCompanyData", () => {
        it("should extract company and symbol using resilient selectors (real tradegate.de page structure: header-row+data-row table, not label:value pairs)", async () => {
            const html = `
                <div id="col1_content">
                  <h2>Example AG</h2>
                  <table class="full grid noHeadBorder">
                    <tr><th>WKN</th><th>K&uuml;rzel</th><th>ISIN</th><th>Handelsw&auml;hrung</th></tr>
                    <tr><td>123456</td><td>EXM</td><td>DE0000000001</td><td>EUR</td></tr>
                  </table>
                  <div id="ListRight">
                    <table class="full fixed right lines marketdata">
                      <tr><th>Bid</th><td>1,00</td></tr>
                    </table>
                  </div>
                </div>
            `;

            const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    url: "https://example.test/detail",
                    text: async () => html
                } as unknown as Response);
            });

            const data = await fetchAdapter.fetchCompanyData("DE0000000001");
            expect(data).toEqual({company: "Example AG", symbol: "EXM"});
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("should not mistake an unrelated table's row for the symbol row when no header matches", async () => {
            const html = `
                <div id="col1_content">
                  <h2>Example AG</h2>
                  <table>
                    <tr><th>Foo</th><th>Bar</th><th>Baz</th></tr>
                    <tr><td>1</td><td>2</td><td>DE0000000001</td></tr>
                  </table>
                </div>
            `;

            vi.spyOn(globalThis, "fetch").mockImplementation(() => {
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    url: "https://example.test/detail",
                    text: async () => html
                } as unknown as Response);
            });

            const data = await fetchAdapter.fetchCompanyData("DE0000000001");
            // No "Kürzel"/"Symbol" header found -> falls back to the scoped
            // table's own row 1 / col 1 ("2"), not a document-global guess.
            expect(data).toEqual({company: "Example AG", symbol: "2"});
        });

        // Shape of the live page for DE0007472060 (2027-01-01).
        it("returns blanks for a security Tradegate does not trade", async () => {
            vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(`
                <div id="col1_content">
                  <h2>Die Gattung wird derzeit nicht an der Tradegate BSX gehandelt.</h2>
                  <div id="footer"><table>
                    <tr><td>Kontakt</td><td>Regelwerk/Bekanntmachungen</td><td>Handelskalender</td></tr>
                    <tr><td>Impressum</td><td>Nutzungsbedingungen</td><td>Datenschutz</td></tr>
                  </table></div>
                </div>
            `, {status: 200}));

            expect(await fetchAdapter.fetchCompanyData("DE0007472060")).toEqual({company: "", symbol: ""});
        });
    });

    describe("fetchMinRateMaxData (ard)", () => {
        it("should parse ARD detail data using fixed-row fallback extraction", async () => {
            const searchHtml = `
                <div id="desktopSearchResult">
                  <table><tbody>
                    <tr onclick="document.location='/wirtschaft/boersenkurse/aktien/xyz-aktie-123.html';"></tr>
                  </tbody></table>
                </div>
            `;

            const detailHtml = `
                <div id="USFkursdaten">
                  <table><tbody>
                    <tr><td>Wert</td><td>2,00</td></tr>
                    <tr><td>x</td><td>x</td></tr>
                    <tr><td>x</td><td>x</td></tr>
                    <tr><td>x</td><td>x</td></tr>
                    <tr><td>x</td><td>x</td></tr>
                    <tr><td>x</td><td>x</td></tr>
                    <tr><td>Tagestief</td><td>1,00</td></tr>
                    <tr><td>Tageshoch</td><td>3,00</td></tr>
                  </tbody></table>
                </div>
            `;

            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValueOnce(new Response(searchHtml, {status: 200}))
                .mockResolvedValueOnce(new Response(detailHtml, {status: 200}));

            const result = await fetchAdapter.fetchMinRateMaxData(
                [{id: 1, isin: "DE0000000001", min: "0", rate: "0", max: "0", cur: "EUR"}],
                async (keys) => {
                    const k = keys ?? [];
                    if (k.includes(BROWSER_STORAGE.SERVICE.key)) {
                        return {[BROWSER_STORAGE.SERVICE.key]: "ard"};
                    }
                    return {};
                }
            );

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(result.data).toHaveLength(1);
            expect(result.data[0]).toMatchObject({
                id: 1,
                rate: "2.00",
                min: "1.00",
                max: "3.00",
                cur: "EUR"
            });
        });
    });

    describe("fetchMinRateMaxData (wstreet)", () => {
        it("should parse rate and 52-week min/max by labels (not fixed row positions)", async () => {
            const searchJson = {
                result: [
                    {
                        link: "/aktien/example-aktie-123"
                    }
                ]
            };

            // Intentionally breaks the old assumptions:
            // - rate table has only one row (old parser required rows[1])
            // - min/max are in a labeled table, not the 'float-start' nodes[1] blob
            const detailHtml = `
                <div class="c2">
                  <table>
                    <tr><td>Kurs</td><td>12,34 €</td></tr>
                  </table>
                </div>
                <div class="fundamental">
                  <table>
                    <tr><td>52-Wochen-Tief</td><td>10,00 €</td></tr>
                    <tr><td>52-Wochen-Hoch</td><td>20,00 €</td></tr>
                  </table>
                </div>
            `;

            let call = 0;
            const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
                call += 1;

                if (call === 1) {
                    // Search RPC request.
                    return Promise.resolve(
                        new Response(JSON.stringify(searchJson), {status: 200})
                    );
                }

                // Detail HTML request.
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    url: String(url),
                    text: async () => detailHtml
                } as unknown as Response);
            });

            const result = await fetchAdapter.fetchMinRateMaxData(
                [{id: 1, isin: "DE0000000001", min: "0", rate: "0", max: "0", cur: "EUR"}],
                async (keys) => {
                    const k = keys ?? [];
                    if (k.includes(BROWSER_STORAGE.SERVICE.key)) {
                        return {[BROWSER_STORAGE.SERVICE.key]: "wstreet"};
                    }
                    return {};
                }
            );

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(result.data).toHaveLength(1);
            expect(result.data[0]).toMatchObject({
                id: 1,
                rate: "12.34",
                min: "10.00",
                max: "20.00",
                cur: "EUR"
            });
        });

        it("should parse an ETF page's 52-week min/max from `div.alpha's own table`, not `div.omega's` unrelated Performance table (real page structure)", async () => {
            const searchJson = {
                result: [
                    {
                        link: "/etf/a0rpwh-ishares-core-msci-world-ucits-etf"
                    }
                ]
            };

            // Real structure (captured 2026-08-03, IE00B4L5Y983): on an ETF
            // page, div.omega is repurposed as a fixed-lookback "Performance"
            // table (3 <td> per row: period, price, %-change) with no
            // Hoch/Tief row at all - unlike a stock page, where div.omega
            // holds the 52-week Hoch/Tief rows. The real values live as the
            // last 2 rows of div.alpha's own table instead.
            const detailHtml = `
                <div class="module c2 refreshBox alpha first">
                  <table class="t-data">
                    <tbody>
                      <tr><td>Börsenplatz</td><td class="right wrap">Stuttgart</td></tr>
                      <tr><td>Letzter Kurs</td><td class="right wrap">125,40 <span class="curSymbol">EUR</span></td></tr>
                      <tr><td>Vortageskurs</td><td class="right wrap">124,92 <span class="curSymbol">EUR</span></td></tr>
                      <tr><td>Volumen</td><td class="right wrap">5,78 Tsd.<span class="curSymbol">Stk.</span></td></tr>
                      <tr><td>52-Wochen Hoch</td><td class="right wrap">126,65 <span class="curSymbol">EUR</span></td></tr>
                      <tr><td>52-Wochen Tief</td><td class="right wrap">102,00 <span class="curSymbol">EUR</span></td></tr>
                    </tbody>
                  </table>
                </div>
                <div class="module c2 first omega">
                  <table class="t-data">
                    <tbody>
                      <tr><td>1 Tag</td><td class="right">125,40 EUR</td><td class="right">+0,38 %</td></tr>
                      <tr><td>1 Woche</td><td class="right">125,64 EUR</td><td class="right">-0,19 %</td></tr>
                      <tr><td>1 Monat</td><td class="right">125,73 EUR</td><td class="right">-0,26 %</td></tr>
                      <tr><td>1 Jahr</td><td class="right">102,12 EUR</td><td class="right">+22,80 %</td></tr>
                    </tbody>
                  </table>
                </div>
            `;

            let call = 0;
            const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
                call += 1;

                if (call === 1) {
                    return Promise.resolve(
                        new Response(JSON.stringify(searchJson), {status: 200})
                    );
                }

                return Promise.resolve({
                    ok: true,
                    status: 200,
                    url: String(url),
                    text: async () => detailHtml
                } as unknown as Response);
            });

            const result = await fetchAdapter.fetchMinRateMaxData(
                [{id: 1, isin: "IE00B4L5Y983", min: "0", rate: "0", max: "0", cur: "EUR"}],
                async (keys) => {
                    const k = keys ?? [];
                    if (k.includes(BROWSER_STORAGE.SERVICE.key)) {
                        return {[BROWSER_STORAGE.SERVICE.key]: "wstreet"};
                    }
                    return {};
                }
            );

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(result.data[0]).toMatchObject({
                id: 1,
                rate: "125.40",
                min: "102.00",
                max: "126.65",
                cur: "EUR"
            });
        });
    });

    describe("fetchMinRateMaxData (goyax)", () => {
        it("should parse rate and year high/low by labels (not fixed row positions)", async () => {
            const goyaxHtml = `
                <div id="instrument-ueberblick">
                  <div>
                    <table>
                      <tbody>
                        <tr><td>52 Wochen-Hoch</td><td>9,00</td></tr>
                        <tr><td>52 Wochen-Tief</td><td>1,00</td></tr>
                      </tbody>
                    </table>
                  </div>
                  <div>
                    <ul class="list-rows">
                      <li>Foo</li>
                    </ul>
                    <ul class="list-rows">
                      <li>Bar</li>
                      <li>Kurs (EUR) 2,00</li>
                    </ul>
                  </div>
                </div>
            `;

            const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((_url) => {
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    url: String(_url),
                    text: async () => goyaxHtml
                } as unknown as Response);
            });

            const result = await fetchAdapter.fetchMinRateMaxData(
                [{id: 1, isin: "DE0000000001", min: "0", rate: "0", max: "0", cur: "EUR"}],
                async (keys) => {
                    const k = keys ?? [];
                    if (k.includes(BROWSER_STORAGE.SERVICE.key)) {
                        return {[BROWSER_STORAGE.SERVICE.key]: "goyax"};
                    }
                    return {};
                }
            );

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(result.data[0]).toMatchObject({
                id: 1,
                rate: "2.00",
                min: "1.00",
                max: "9.00",
                cur: "EUR"
            });
        });

        it("should parse 52-week high/low from the real 'Statistiken' matrix table (no combined 52-week label exists on the live site)", async () => {
            const goyaxHtml = `
                <div id="instrument-ueberblick">
                  <div>
                    <table>
                      <tbody>
                        <tr><td>unused</td></tr>
                      </tbody>
                    </table>
                    <div class="instrument-statistik">
                      <table>
                        <thead>
                          <tr><th></th><th>7 Tage</th><th>1 Monat</th><th>6 Monate</th><th>1 Jahr</th><th>3 Jahre</th><th>5 Jahre</th></tr>
                        </thead>
                        <tbody>
                          <tr><th>Performance [%]</th><td>+9,06</td><td>+18,00</td><td>-1,71</td><td>-33,06</td><td>+35,71</td><td>+34,25</td></tr>
                          <tr><th>Hoch</th><td>164,72</td><td>164,72</td><td>178,98</td><td>257,70</td><td>283,95</td><td>283,95</td></tr>
                          <tr><th>Tief</th><td>141,82</td><td>127,52</td><td>127,52</td><td>127,52</td><td>120,02</td><td>79,59</td></tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <div>
                    <ul class="list-rows">
                      <li>Foo</li>
                    </ul>
                    <ul class="list-rows">
                      <li>Bar</li>
                      <li>Kurs (EUR) 164,24</li>
                    </ul>
                  </div>
                </div>
            `;

            const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((_url) => {
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    url: String(_url),
                    text: async () => goyaxHtml
                } as unknown as Response);
            });

            const result = await fetchAdapter.fetchMinRateMaxData(
                [{id: 1, isin: "DE0007164600", min: "0", rate: "0", max: "0", cur: "EUR"}],
                async (keys) => {
                    const k = keys ?? [];
                    if (k.includes(BROWSER_STORAGE.SERVICE.key)) {
                        return {[BROWSER_STORAGE.SERVICE.key]: "goyax"};
                    }
                    return {};
                }
            );

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(result.data[0]).toMatchObject({
                id: 1,
                rate: "164.24",
                min: "127.52",
                max: "257.70",
                cur: "EUR"
            });
        });

        it("reports the currency detected on the page, not a hardcoded EUR", async () => {
            // extractGoyaxRate detects the currency (and its doc comment says the
            // old hardcoded EUR was the bug), but goyaxFetcher used to destructure
            // it away and return DEFAULT_CURRENCY regardless. A truthy `cur`
            // suppresses useOnlineStockData's ISIN-based USD fallback AND makes
            // stockCur === uiCur yield a divisor of 1, so a USD-quoted instrument
            // was carried into mValue/mEuroChange/the depot total unconverted.
            // The two tests above both use EUR markup, so neither discriminates.
            const goyaxHtml = `
                <div id="instrument-ueberblick">
                  <div>
                    <table><tbody>
                      <tr><td>52 Wochen-Hoch</td><td>9,00</td></tr>
                      <tr><td>52 Wochen-Tief</td><td>1,00</td></tr>
                    </tbody></table>
                  </div>
                  <div>
                    <ul class="list-rows"><li>Foo</li></ul>
                    <ul class="list-rows">
                      <li>Bar</li>
                      <li>Kurs (USD) 2,00 $</li>
                    </ul>
                  </div>
                </div>
            `;

            vi.spyOn(globalThis, "fetch").mockImplementation((_url) =>
                Promise.resolve({
                    ok: true,
                    status: 200,
                    url: String(_url),
                    text: async () => goyaxHtml
                } as unknown as Response)
            );

            const result = await fetchAdapter.fetchMinRateMaxData(
                [{id: 1, isin: "US0378331005", min: "0", rate: "0", max: "0", cur: ""}],
                async (keys) =>
                    (keys ?? []).includes(BROWSER_STORAGE.SERVICE.key)
                        ? {[BROWSER_STORAGE.SERVICE.key]: "goyax"}
                        : {}
            );

            expect(result.data[0]).toMatchObject({id: 1, cur: "USD"});
        });

        it("still falls back to EUR when the page carries no currency marker", async () => {
            const goyaxHtml = `
                <div id="instrument-ueberblick">
                  <div>
                    <table><tbody>
                      <tr><td>52 Wochen-Hoch</td><td>9,00</td></tr>
                      <tr><td>52 Wochen-Tief</td><td>1,00</td></tr>
                    </tbody></table>
                  </div>
                  <div>
                    <ul class="list-rows"><li>Foo</li></ul>
                    <ul class="list-rows">
                      <li>Bar</li>
                      <li>Kurs 2,00</li>
                    </ul>
                  </div>
                </div>
            `;

            vi.spyOn(globalThis, "fetch").mockImplementation((_url) =>
                Promise.resolve({
                    ok: true,
                    status: 200,
                    url: String(_url),
                    text: async () => goyaxHtml
                } as unknown as Response)
            );

            const result = await fetchAdapter.fetchMinRateMaxData(
                [{id: 1, isin: "DE0007164600", min: "0", rate: "0", max: "0", cur: ""}],
                async (keys) =>
                    (keys ?? []).includes(BROWSER_STORAGE.SERVICE.key)
                        ? {[BROWSER_STORAGE.SERVICE.key]: "goyax"}
                        : {}
            );

            expect(result.data[0]).toMatchObject({id: 1, cur: "EUR"});
        });
    });

    describe("fetchIndexData", () => {
        it("reads each selected index from its own wallstreet-online page", async () => {
            const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
                new Response(
                    `<div id="quoteBoxMarker">
                        <div class="quoteValue"><span>26.107,51</span></div>
                    </div>`,
                    {status: 200}
                )
            );

            const result = await fetchAdapter.fetchIndexData({keys: ["dax"]});

            expect(result).toEqual([{key: "dax", value: 26107.51}]);
            expect(fetchMock.mock.calls.every(([url]) =>
                String(url).startsWith("https://www.wallstreet-online.de/indizes/")
            )).toBe(true);
        });
    });

    describe("fetchExchangesData", () => {
        it("should correctly parse a data-rate value in scientific notation (real fx-rate.net markup for low-value currencies like VND/IDR/IRR)", async () => {
            const fxHtml = `
                <div class="display_area parameters" data-amount="1"
                    data-rate="3.80749993431E-5"
                    data-currency="VND"
                    data-currency_pair="USD">
                </div>
            `;

            vi.spyOn(globalThis, "fetch").mockResolvedValue(
                new Response(fxHtml, {status: 200})
            );

            const result = await fetchAdapter.fetchExchangesData(["VNDUSD"]);

            expect(result).toEqual([{key: "VNDUSD", value: 3.80749993431e-5}]);
        });

        it("should still parse a plain decimal data-rate value", async () => {
            const fxHtml = `
                <div class="display_area parameters" data-amount="1" data-rate="1.0854"></div>
            `;

            vi.spyOn(globalThis, "fetch").mockResolvedValue(
                new Response(fxHtml, {status: 200})
            );

            const result = await fetchAdapter.fetchExchangesData(["EURUSD"]);

            expect(result).toEqual([{key: "EURUSD", value: 1.0854}]);
        });
    });

    describe("fetchExchangesData with a page that has no rate", () => {
        it.each([["no rate element", "<p>Maintenance</p>"], ["a rate without a number", '<div data-rate="n/a"></div>'], ["a rate of 0", '<div data-rate="0"></div>']])(
            "leaves out the pair (%s) and keeps the others", async (_name, broken) => {
                vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => new Response(
                    String(url).includes("cp_input=USD") ? broken : '<div data-rate="0.95"></div>', {status: 200}
                ));

                expect(await fetchAdapter.fetchExchangesData(["EURUSD", "EURCHF"]))
                    .toEqual([{key: "EURCHF", value: 0.95}]);
            });
    });

    describe("fetchMinRateMaxData with a page that has no price", () => {
        const pages: Record<string, (_price: string) => string> = {
            ard: (price) => `
                <div id="desktopSearchResult"><table><tbody>
                    <tr onclick="document.location='/wirtschaft/boersenkurse/x'"><td>x</td></tr>
                </tbody></table></div>
                <div id="USFkursdaten"><table><tbody><tr><td>Kurs</td><td>${price} €</td></tr></tbody></table></div>`,
            goyax: (price) => `
                <div id="instrument-ueberblick"><div></div><div><ul><li>Kurs ${price} €</li></ul></div></div>`,
            wstreet: (price) => `<table><tr><td>Kurs</td><td>${price} EUR</td></tr></table>`
        };
        const quote = async (service: string, price: string) => {
            fetchAdapter.clearCache();
            vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => new Response(
                service === "wstreet" && !String(url).endsWith("/detail")
                    ? JSON.stringify({result: [{link: "/detail"}]})
                    : pages[service](price),
                {status: 200}
            ));
            return fetchAdapter.fetchMinRateMaxData(
                [{id: 1, isin: "DE0007164600", min: "0", rate: "0", max: "0", cur: ""}],
                async () => ({[BROWSER_STORAGE.SERVICE.key]: service})
            );
        };

        it.each(
            Object.keys(pages).flatMap((service) => ["0", "0,00", "-", "k. A."].map((price) => [service, price]))
        )("reports the quote as failed (%s, '%s')", async (service, price) => {
            expect(await quote(service, price)).toEqual({data: [null], failedIsins: ["DE0007164600"]});
        });

        it.each(Object.keys(pages))("still takes a very low price (%s)", async (service) => {
            const {data, failedIsins} = await quote(service, "0,0005");
            expect(Number(data[0]?.rate)).toBe(0.0005);
            expect(failedIsins).toEqual([]);
        });
    });

    it("fetchMinRateMaxData rejects with an AbortError when canceled, not with failed ISINs", async () => {
        const controller = new AbortController();
        controller.abort();
        vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("canceled"));

        await expect(fetchAdapter.fetchMinRateMaxData(
            [{id: 1, isin: "US0378331005", min: "0", rate: "0", max: "0", cur: "USD"}],
            async () => ({[BROWSER_STORAGE.SERVICE.key]: "goyax"}),
            {signal: controller.signal}
        )).rejects.toMatchObject({name: "AbortError"});
    });

    // Shapes taken from onvista.de's live SAP / Apple / unknown-ISIN pages
    // (2026-12-19): the stock page embeds its data as Next.js JSON, with
    // only UPCOMING calendar events; an unknown ISIN redirects to the finder.
    describe("fetchDateData (onvista)", () => {
        const event = (type: string, date: string, subcategory?: string) => ({
            type: "V1CalendarEvent",
            eventCategoryType: type,
            datetimeStart: `${date}T00:00:00.000+00:00`,
            stocksCompanyEvent: subcategory === undefined
                ? {}
                : {companyEvent: {nameSubcategory: subcategory}}
        });
        const onvistaPage = (calendarEvents: unknown, page = "/aktien/[...snapshot]") =>
            `<html><body><div id="__next"></div><script id="__NEXT_DATA__" type="application/json">${
                JSON.stringify({page, props: {pageProps: {data: {calendarEvents}}}})
            }</script></body></html>`;
        const sapEvents = [
            event("RESULT_REPORTS", "2027-01-28", "Ergebnisberichte"),
            event("RESULT_REPORTS", "2027-04-22", "Ergebnisberichte"),
            event("GENERAL_MEETING", "2027-05-05", "Hauptversammlung"),
            event("RESULT_REPORTS", "2027-07-21", "Ergebnisberichte")
        ];
        const NOW = Date.UTC(2026, 11, 19);

        describe("parseOnvistaDates", () => {
            it("takes the earliest meeting and result-report dates as UTC midnight", () => {
                expect(parseOnvistaDates(onvistaPage(sapEvents), NOW)).toEqual({
                    gm: Date.UTC(2027, 4, 5),
                    qf: Date.UTC(2027, 0, 28)
                });
            });

            it("does not depend on list order", () => {
                expect(parseOnvistaDates(onvistaPage([...sapEvents].reverse()), NOW)).toEqual({
                    gm: Date.UTC(2027, 4, 5),
                    qf: Date.UTC(2027, 0, 28)
                });
            });

            it("skips investor conferences filed under GENERAL_MEETING", () => {
                const events = [
                    event("GENERAL_MEETING", "2027-02-01", "Analysten-, Investoren- & Aktionärskonferenzen"),
                    event("GENERAL_MEETING", "2027-05-05", "Hauptversammlung")
                ];
                expect(parseOnvistaDates(onvistaPage(events), NOW)?.gm).toBe(Date.UTC(2027, 4, 5));
            });

            it("accepts a GENERAL_MEETING without a subcategory", () => {
                const events = [event("GENERAL_MEETING", "2027-05-05")];
                expect(parseOnvistaDates(onvistaPage(events), NOW)?.gm).toBe(Date.UTC(2027, 4, 5));
            });

            it("ignores past events and other categories", () => {
                const events = [
                    event("RESULT_REPORTS", "2026-10-21", "Ergebnisberichte"),
                    event("GENERAL_MEETING", "2026-05-05", "Hauptversammlung"),
                    event("DIVIDENDS", "2027-02-18", "Dividenden"),
                    event("RESULT_REPORTS", "2026-12-19", "Ergebnisberichte")
                ];
                // An event dated today still counts as upcoming.
                expect(parseOnvistaDates(onvistaPage(events), NOW)).toEqual({gm: 0, qf: Date.UTC(2026, 11, 19)});
            });

            it("skips entries without a usable date", () => {
                const events = [
                    null,
                    {...event("RESULT_REPORTS", "2027-01-01"), datetimeStart: 1798761600000},
                    {...event("RESULT_REPORTS", "2027-01-01"), datetimeStart: "soon"},
                    event("RESULT_REPORTS", "2027-04-22")
                ];
                expect(parseOnvistaDates(onvistaPage(events), NOW)).toEqual({gm: 0, qf: Date.UTC(2027, 3, 22)});
            });

            it("reports an empty calendar as a successful lookup with no dates", () => {
                // Apple's page: a real stock page with `calendarEvents: []`.
                expect(parseOnvistaDates(onvistaPage([]), NOW)).toEqual({gm: 0, qf: 0});
            });

            it("treats the finder page (unknown ISIN) as a failed lookup", () => {
                expect(parseOnvistaDates(onvistaPage(undefined, "/aktien/finder/[[...finder]]"), NOW)).toBeNull();
            });

            it("treats a page without the data block, or with broken JSON, as a failed lookup", () => {
                expect(parseOnvistaDates("<html><body>Bitte warten…</body></html>", NOW)).toBeNull();
                expect(parseOnvistaDates(
                    '<script id="__NEXT_DATA__" type="application/json">{not json</script>',
                    NOW
                )).toBeNull();
                expect(parseOnvistaDates(onvistaPage("not an array"), NOW)).toBeNull();
            });
        });

        it("addresses the stock page by ISIN", async () => {
            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValue(new Response(onvistaPage(sapEvents), {status: 200}));

            const [result] = await fetchAdapter.fetchDateData([{key: 7, value: "DE0007164600"}]);

            expect(String(fetchMock.mock.calls[0][0])).toBe("https://www.onvista.de/aktien/DE0007164600");
            expect(result?.key).toBe(7);
            expect(result?.value.gm).toBe(Date.UTC(2027, 4, 5));
            expect(result?.value.qf).toBe(Date.UTC(2027, 0, 28));
        });

        it("caches the extracted dates, so a repeat call makes no request", async () => {
            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValue(new Response(onvistaPage(sapEvents), {status: 200}));

            const first = await fetchAdapter.fetchDateData([{key: 1, value: "DE0007164600"}]);
            const second = await fetchAdapter.fetchDateData([{key: 1, value: "DE0007164600"}]);

            expect(second).toEqual(first);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            // Only the small result is cached, not the large page body.
            const keys = fetchAdapter.getCacheStats().keys;
            expect(keys).toContain("dates:https://www.onvista.de/aktien/DE0007164600");
            expect(keys).not.toContain("https://www.onvista.de/aktien/DE0007164600");
        });

        it("omits an unknown ISIN and backs off instead of re-requesting it", async () => {
            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValue(new Response(onvistaPage(undefined, "/aktien/finder/[[...finder]]"), {status: 200}));

            expect(await fetchAdapter.fetchDateData([{key: 1, value: "XX0000000000"}])).toEqual([]);
            expect(await fetchAdapter.fetchDateData([{key: 1, value: "XX0000000000"}])).toEqual([]);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("omits an entry whose request failed", async () => {
            vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("forbidden", {status: 403}));

            expect(await fetchAdapter.fetchDateData([{key: 1, value: "DE0007164600"}])).toEqual([]);
        });

        it("does not arm the backoff when the caller cancels", async () => {
            const controller = new AbortController();
            const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
                controller.abort();
                const err = new Error("Aborted");
                err.name = "AbortError";
                return Promise.reject(err);
            });

            expect(await fetchAdapter.fetchDateData(
                [{key: 1, value: "DE0007164600"}],
                {signal: controller.signal}
            )).toEqual([]);

            fetchMock.mockResolvedValue(new Response(onvistaPage(sapEvents), {status: 200}));
            const [retried] = await fetchAdapter.fetchDateData([{key: 1, value: "DE0007164600"}]);
            expect(retried?.value.gm).toBe(Date.UTC(2027, 4, 5));
            expect(fetchMock).toHaveBeenCalledTimes(2);
        });

        it("does not retry a failed request on every call within the backoff window", async () => {
            // Regression: a failure was once not remembered at all, so under a
            // host-wide 403 every stock whose meeting/quarter day was past was
            // re-requested on every page load. A 403 is final (only 429/5xx
            // are retried), so this is one fetch() per uncached call.
            const fetchMock = vi
                .spyOn(globalThis, "fetch")
                .mockResolvedValue(new Response("forbidden", {status: 403}));

            expect(await fetchAdapter.fetchDateData([{key: 1, value: "DE0007164600"}])).toEqual([]);
            expect(await fetchAdapter.fetchDateData([{key: 1, value: "DE0007164600"}])).toEqual([]);
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it("retries a failed lookup again once the backoff window has passed", async () => {
            vi.useFakeTimers();
            try {
                const fetchMock = vi
                    .spyOn(globalThis, "fetch")
                    .mockResolvedValue(new Response("forbidden", {status: 403}));

                await fetchAdapter.fetchDateData([{key: 1, value: "DE0007164600"}]);
                expect(fetchMock).toHaveBeenCalledTimes(1);

                await vi.advanceTimersByTimeAsync(CACHE_POLICY.DATE_LOOKUP_FAILURE_TTL_MS + 1);

                await fetchAdapter.fetchDateData([{key: 1, value: "DE0007164600"}]);
                expect(fetchMock).toHaveBeenCalledTimes(2);
            } finally {
                vi.useRealTimers();
            }
        });

        it("keeps successful entries when a sibling entry's lookup fails", async () => {
            vi.spyOn(globalThis, "fetch").mockImplementation((url) =>
                String(url).includes("XX0000000000")
                    ? Promise.reject(new Error("network down"))
                    : Promise.resolve(new Response(onvistaPage(sapEvents), {status: 200}))
            );

            const result = await fetchAdapter.fetchDateData([
                {key: 1, value: "XX0000000000"},
                {key: 2, value: "DE0007164600"}
            ]);

            // Only the failed one is dropped; the good one survives with its data.
            expect(result.map((r) => r.key)).toEqual([2]);
            expect(result[0].value.qf).toBe(Date.UTC(2027, 0, 28));
        });
    });

    describe("fetchMaterialData", () => {
        it("reads each selected material from its own wallstreet-online page", async () => {
            const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
                new Response(
                    `<div id="quoteBoxMarker">
                        <div class="quoteValue"><span>2.345,67</span></div>
                        <div class="quote_currency">USD</div>
                    </div>`,
                    {status: 200}
                )
            );

            const result = await fetchAdapter.fetchMaterialData({keys: ["au"]});

            expect(result.length).toBeGreaterThan(0);
            expect(fetchMock.mock.calls.every(([url]) =>
                String(url).startsWith("https://www.wallstreet-online.de/rohstoffe/")
            )).toBe(true);
        });
    });
});
