/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

// `npm run test:extension`: installs the packaged .xpi in a real Firefox. Needs
// `build:prod` first, so it is not part of `npm run check`; CI runs it.
import {defineConfig} from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/extension/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 90_000
  }
});
