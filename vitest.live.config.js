/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

// `npm run test:live`: runs the scrapers against the real websites. Opt-in and
// deliberately NOT part of `npm run check` or CI — it depends on third-party
// sites being up and unchanged, which is exactly what it is meant to detect.
// The unit tests parse saved HTML and stay green when a live site changes.
import {fileURLToPath, URL} from "node:url";
import {defineConfig} from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      {find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url))},
      {find: "@test", replacement: fileURLToPath(new URL("./tests/unit/support", import.meta.url))}
    ]
  },
  test: {
    // Node, not happy-dom: happy-dom replaces `fetch` with its own browser-
    // style one (CORS included). The providers only need DOMParser, which the
    // setup file supplies from happy-dom.
    environment: "node",
    // Refuses a run within 30 minutes of the last one (see runGuard.ts).
    globalSetup: ["tests/live/runGuard.ts"],
    setupFiles: ["tests/live/setup.ts"],
    include: ["tests/live/**/*.live.test.ts"],
    testTimeout: 90_000
  }
});
