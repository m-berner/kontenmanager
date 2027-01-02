/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import { execFileSync } from "child_process";
import { defineConfig, loadEnv } from "vite";
import { fileURLToPath, URL } from "url";
import vue from "@vitejs/plugin-vue";
import vuetify from "vite-plugin-vuetify";
import { viteStaticCopy } from "vite-plugin-static-copy";
import zipPack from "vite-plugin-zip-pack";

/**
 * What the options page shows to tell two builds of one version apart.
 * `modified`: something that goes into the build differs from the commit.
 * Without git (a source archive), only the time is known.
 */
function buildInfo() {
  const git = (...args) => execFileSync("git", args, {
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"]
  }).trim();
  const time = new Date().toISOString();
  try {
    return {
      time,
      commit: git("rev-parse", "--short=7", "HEAD"),
      modified: git("status", "--porcelain", "--", "src", "manifest.json", "package.json", "package-lock.json", "vite.config.js") !== ""
    };
  } catch {
    return { time, commit: "", modified: false };
  }
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const {
    BUILD_DIR = "build",
    EXTENSIONS_DIR = "..",
    RELEASE_DIR = "extensions",
    RELEASE_XPI = "kontenmanager@gmx.de.xpi"
  } = env;

  // Base configs shared across all modes (including test)
  const baseConfig = {
    // root is "./src" below, but .env files live at the project root — without this, Vite's
    // client-side import.meta.env injection looks in src/ and silently misses them.
    envDir: fileURLToPath(new URL(".", import.meta.url)),
    define: {
      // vue-i18n reads this at import time and, when it is not a boolean,
      // defaults it to `true` — which is how the app ended up running the
      // Legacy API path (deprecated in v11, removed in v12) purely by omission.
      // `plugins/i18n.ts` now passes `legacy: false as const`, which already
      // decides the runtime mode; this define is what actually drops the legacy
      // code from the bundle and pins the answer at build time so the two
      // cannot drift apart. Both must stay false together.
      __VUE_I18N_LEGACY_API__: false
    },
    resolve: {
      alias: [
        {
          find: "@",
          replacement: fileURLToPath(new URL("./src", import.meta.url))
        },
        {
          find: "@test",
          replacement: fileURLToPath(new URL("./tests/unit/support", import.meta.url))
        }
      ]
    }
  };

  // Shared by both development and production builds. Production additionally zips a release
  // .xpi (see prodConfig below) — everything else about the build is identical, so keep it in
  // one place rather than two configs that have to be edited in lockstep.
  const appConfig = {
    define: { ...baseConfig.define, __BUILD_INFO__: JSON.stringify(buildInfo()) },
    plugins: [
      vue(),
      vuetify({ autoImport: true }),
      viteStaticCopy({
        targets: [
          { src: "../manifest.json", dest: BUILD_DIR, overwrite: true },
          { src: "adapters/ui/assets/icon16.png", dest: ".", overwrite: true },
          { src: "adapters/ui/_locales/de/gui.json", dest: ".", rename: "../../../../_locales/de/gui.json", overwrite: true },
          { src: "adapters/ui/_locales/de/messages.json", dest: ".", rename: "../../../../_locales/de/messages.json", overwrite: true },
          { src: "adapters/ui/_locales/en/gui.json", dest: ".", rename: "../../../../_locales/en/gui.json", overwrite: true },
          { src: "adapters/ui/_locales/en/messages.json", dest: ".", rename: "../../../../_locales/en/messages.json", overwrite: true }
        ]
      }),
      viteStaticCopy({
        hook: "closeBundle",
        targets: [
          { src: `../${BUILD_DIR}/**`, dest: `${EXTENSIONS_DIR}/kontenmanager@gmx.de/`, rename: { stripBase: 1 }, overwrite: true }
        ]
      })
    ].filter(Boolean),
    assetsInclude: ["**/*.svg", "**/*.png"],
    root: "./src",
    base: "./",
    build: {
      minify: false,
      sourcemap: false, // if enabled, one has to change outDir too
      cssMinify: false,
      cssCodeSplit: true,
      target: ["es2022", "firefox140"],
      assetsDir: "adapters/ui/assets",
      // WebExtension CSP disallows inlined data: URIs for assets — keep every asset its own file.
      assetsInlineLimit: 0,
      emptyOutDir: true,
      outDir: `../${BUILD_DIR}`,
      // The module-preload polyfill is for assets fetched over a network; irrelevant (and unwanted)
      // for an extension loaded from local disk.
      modulePreload: false,
      css: { devSourcemap: false },
      // vendor.js is intentionally one large, unminified chunk (see manualChunks below) — raise the
      // default 500kB budget so that choice doesn't trip Rollup's warning on every build.
      chunkSizeWarningLimit: 2000,
      rollupOptions: {
        input: {
          background: "src/adapters/ui/entrypoints/background.html",
          app: "src/adapters/ui/entrypoints/app.html",
          options: "src/adapters/ui/entrypoints/options.html"
        },
        output: {
          // Give the shared vendor runtime a stable, honest name. Without this, rollup's automatic
          // chunk-splitting names the chunk after whichever module it happens to land on (it used
          // to end up as "router.js", even though most of its contents were unrelated Vue/Vuetify
          // runtime code). "router.js" can silently shift on unrelated changes elsewhere.
          manualChunks(id) {
            if (id.includes("node_modules")) return "vendor";
          },
          entryFileNames: "adapters/ui/entrypoints/[name].js",
          chunkFileNames: "[name].js",
          assetFileNames: "adapters/ui/assets/[name].[ext]",
          format: "es"
        }
      }
    }
  };

  const prodConfig = {
    ...appConfig,
    plugins: [
      ...appConfig.plugins,
      zipPack({
        inDir: `./${BUILD_DIR}`,
        outDir: `${RELEASE_DIR}`,
        outFileName: `${RELEASE_XPI}`
      })
    ]
  };

  const testConfig = {
    cacheDir: "test-app/node_modules/.vite",
    // The same two plugins the app build uses, so a unit test can mount a real
    // .vue component with Vuetify's components auto-imported (W14: see
    // tests/unit/support/mount.ts). They only act on files a test imports.
    plugins: [
      vue(),
      vuetify({ autoImport: true })
    ],
    test: {
      globals: true,
      environment: "happy-dom",
      // vmThreads builds the happy-dom environment once per worker and runs each
      // test file in a fresh VM context, so per-file isolation is kept while the
      // ~0.8s environment setup is no longer paid 89 times (~12.4s -> ~8.4s).
      // Not `isolate: false`: that shares module state across files, and the
      // suite relies on per-file `vi.stubGlobal("browser", ...)` and fresh Pinia/
      // module state — measured: no faster than vmThreads, and one test fails.
      pool: "vmThreads",
      setupFiles: ["vitest-setup.js"],
      include: [
        "tests/unit/**/*.test.ts",
        "tests/unit/**/*.spec.ts"
      ],
      // `npm run test:coverage`. The thresholds sit just below the measured
      // coverage, so a change that drops it noticeably fails the run instead
      // of going unnoticed. Raise them when coverage rises.
      coverage: {
        provider: "v8",
        // .vue files are included since the test config loads the Vue plugin
        // (before that, v8 could not parse a .vue file no test loaded: 47
        // PARSE_ERRORs). They get their own, lower thresholds below.
        include: ["src/**/*.ts", "src/**/*.vue"],
        exclude: ["src/**/*.d.ts", "src/**/_locales/**"],
        reporter: ["text-summary", "html"],
        reportsDirectory: "test-results/coverage",
        // Per file type, not global: Vitest counts glob-matched files in the
        // global numbers too, so a global threshold would mix the two. The
        // text summary printed by the run is that mixed total; the thresholds
        // below are what is enforced.
        thresholds: {
          // .ts measured 2027-01-02: 96.8% statements, 90.6% branches,
          // 98.4% functions, 97.6% lines.
          "src/**/*.ts": {
            statements: 95.8,
            branches: 89.5,
            functions: 97.3,
            lines: 96.6
          },
          // Components. Separate, because templates leave more functions and
          // branches uncovered. Measured 2027-01-02: 96.6% statements, 91.5%
          // branches, 93.7% functions, 97.7% lines.
          "src/**/*.vue": {
            statements: 95.5,
            branches: 90.3,
            functions: 92.5,
            lines: 96.6
          }
        }
      }
    }
  };

  if (mode === "development") {
    return { ...baseConfig, ...appConfig };
  } else if (mode === "test") {
    return { ...baseConfig, ...testConfig };
  } else {
    return { ...baseConfig, ...prodConfig };
  }
});
