---
name: update-dependencies
description: Update the npm packages (package.json, package-lock.json, overrides, tools pinned inside npm scripts) in small verified groups, close npm audit findings, and hold back versions a peer dependency does not support yet. Use when npm outdated or npm audit reports something, when Dependabot PRs pile up, or periodically. Not for GitHub Actions versions, which Dependabot handles.
---

### Skill: Update Dependencies

#### Purpose
Bring the npm packages up to date without breaking the add-on: small groups, each verified, each its
own commit, and every version held back on purpose named with its reason.

#### When to Use
- `npm outdated` or `npm audit` reports something, or Dependabot PRs pile up.
- Periodically, separate from feature work, on a clean working tree.

---

### What Is Special Here

- **Everything is in `devDependencies`, also what ships.** Vite bundles `vue`, `vue-router`,
  `vue-i18n`, `vuetify`, `pinia` and `@mdi/js` into the add-on, so an update of these reaches the
  user. The other packages are tools. `npm audit --omit=dev` is therefore always empty and says
  nothing.
- **Exact pins and `^` ranges are mixed.** Keep each entry's style. `npm install pkg@1.2.3` writes
  `^1.2.3`, so use `--save-exact` for the pinned ones. `npm update` does not move exact pins.
- **`npm outdated` misses three places:** `overrides`, tools pinned inside `scripts`
  (`addons-linter@…` in `lint:addon`) and `packageManager`. The snippet below lists them.
- **Peer conflicts stop the install on purpose** (`legacy-peer-deps=false` in `.npmrc`). Never use
  `--force` or `--legacy-peer-deps`, and never `npm audit fix --force`, which installs majors.
- **The builds leave the repository.** The `.env` files copy them into the user's own Firefox
  profile, and `build:prod` overwrites the `.xpi` in `releases/firefox/`, which git ignores. Use the
  redirected build in the playbook, never the plain scripts.

#### Packages that move together

| Group | Packages |
|---|---|
| Vue | `vue`, `vue-router`, `vue-i18n`, `pinia`, `@vitejs/plugin-vue`, `@vue/test-utils`, `vue-tsc` |
| Vuetify | `vuetify`, `vite-plugin-vuetify` |
| Vite/Vitest | `vite`, `vite-plugin-*`, `vitest` and `@vitest/coverage-v8` (same version), `happy-dom` |
| Lint | `eslint`, `eslint-plugin-*`, `vue-eslint-parser`, `globals`, `typescript-eslint` and `@typescript-eslint/parser` (same version) |
| Types | `typescript`, `@types/*`, `@web-types/vue` |
| Playwright | `@playwright/test` |

#### Held back

- **TypeScript 7** (checked 2027-01-01): `typescript-eslint` 8.79.0 allows only `<6.1.0`, and the
  `@volar` packages that `vue-tsc` is built on allow only `<7`. The range of `vue-tsc` itself
  (`>=5.0.0`) is open-ended and proves nothing.

Check each time whether the reason still holds. When it no longer does, remove the entry here and the
matching `ignore` rule in `.github/dependabot.yml`.

---

### Update Playbook (Step-by-Step)

1. **Start clean.** `git status` must show no changes to `package.json` or `package-lock.json`. Run
   `npm ci` and `npm run check`, so that a later failure is known to come from an update.

2. **Take stock.** Run the snippet below, `npm outdated` and `npm audit`. Sort the updates into the
   groups above, and into patch/minor and major.

3. **Read the changes before installing.**
   - Majors, and every update of a bundled package: read the release notes of all versions in
     between. Look for what this app uses: Vuetify's table filter and `update:current-items` shapes
     (`bookingSearch.ts`, `companyQuoteLoader.ts`), its validation of disabled inputs, Vue's
     `defineExpose` unwrapping.
   - Leave out a version published less than three days ago, unless it closes an `npm audit`
     finding. Broken and hijacked releases are usually pulled within that time.
   - A major is its own task. Describe what it needs and ask the user before starting it.

4. **Update one group at a time**, tools first and bundled packages last:
   ```powershell
   npm install --save-dev --save-exact vite@8.4.6            # pinned entries
   npm install --save-dev typescript-eslint@^8.79.0 "@typescript-eslint/parser@^8.79.0"
   ```
   Then check `git diff package.json`: only the intended lines, each in its old style. If `npm
   install` reports a peer conflict, take the version out again and report it as held back.

5. **Close what `npm audit` still reports.** In this order:
   1. Update the direct dependency that brings the package in (`npm ls <package>`).
   2. `npm audit fix`, without `--force`. It changes the lock file only.
   3. An `overrides` entry, only within the major its users ask for. Raise the lower bound of an
      existing entry instead of adding a second one.

   Also try to remove each existing override: if `npm audit` stays clean without it after
   `npm install`, it is no longer needed. Judge a finding by whether the package is bundled: a
   denial of service in a test tool is not urgent, but say so instead of leaving it out.

6. **Verify each group** with `npm run check`. Fix what an update breaks in the code or the test;
   never loosen a rule, a type or a coverage threshold to get past it. New lint rules that report many
   places are a separate commit.

7. **Verify the add-on** once all groups are in, or after each one that holds a bundled package or a
   build tool. Redirected, so neither the Firefox profile nor the release file is touched:
   ```bash
   export EXTENSIONS_DIR=../test-app RELEASE_DIR=test-app/release
   export EXTENSION_XPI="test-app/release/kontenmanager@gmx.de.xpi"
   npm run build:prod
   npx --yes addons-linter@<version from lint:addon> "./$EXTENSION_XPI"
   npm run test:extension
   npm run test:coverage
   ```
   The last three do not depend on each other and can run in parallel after the build. The linter
   must report 0 errors; compare its warnings with those before the update. `test:extension` starts
   the installed Firefox headless with a throwaway profile.

   **Never run `npm run test:e2e` or any other Playwright test**, and not `npm run test:live` either,
   which can get the user's connection blocked by the quote sites. The user runs them.

8. **Update what names a version:** the Node and npm versions in `README.md` (technology list and "Requirements"),
   `packageManager`, `node-version` in `.github/workflows/ci.yml`, the groups and `ignore` rules in
   `.github/dependabot.yml`, and this file's tables. Grep the docs for the old major of anything that
   got a new one.

9. **Report, then ask before committing.** One commit per group, `package.json` and
   `package-lock.json` together, e.g. `chore(deps): update the lint packages`; name the versions and
   any code change in the body. The report lists:
   - what was updated, from which version to which, and which of it ships in the add-on;
   - what was held back, and why;
   - the remaining `npm audit` findings;
   - what the user should run or look at: `npm run test:e2e` after any bundled or build package, and
     the screens an update of Vuetify may change. After an update of `@playwright/test`, they must run
     `npx playwright install firefox` first, or every e2e test fails at the browser start.

If an update cannot be made to work, restore both files from git and run `npm ci`. Do not commit a
lock file that does not match `package.json`.

---

### Automation Snippet (Node.js)

Read-only. Lists each outdated package with the size of the step, the age of the newest version and
whether it ships; for a major, also the peer ranges that decide whether it can be installed. Save it
as a scratch `.mjs` file outside the repository and run it with `node` from the repository root.

```js
import {spawnSync} from "node:child_process";
import fs from "node:fs";

const BUNDLED = new Set(["vue", "vue-router", "vue-i18n", "vuetify", "pinia", "@mdi/js"]);
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8")).packages;

const registry = async (name) => {
    const res = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`);
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
    return res.json();
};
const step = (from, to) => {
    const [a, b] = [from, to].map((v) => v.split("-")[0].split(".").map(Number));
    return a[0] !== b[0] ? "MAJOR" : a[1] !== b[1] ? "minor" : "patch";
};
const ageInDays = (meta, version) => Math.floor((Date.now() - Date.parse(meta.time[version])) / 86_400_000);

// Exit code 1 only means that something is outdated.
const run = spawnSync("npm outdated --json", {shell: true, encoding: "utf8"});
const outdated = Object.entries(JSON.parse(run.stdout || "{}"));
if (outdated.some(([key]) => key === "error")) throw new Error(run.stdout);

const lines = await Promise.all(outdated.map(async ([name, {current, latest}]) => {
    const size = step(current ?? "0.0.0", latest);
    const age = ageInDays(await registry(name), latest);
    let line = `${size}  ${name}  ${current} -> ${latest}  (${age} days old)${BUNDLED.has(name) ? "  SHIPS" : ""}`;
    if (size === "MAJOR") {
        const dependents = Object.keys(lock)
            .filter((path) => lock[path].peerDependencies?.[name])
            .map((path) => path.split("node_modules/").at(-1));
        for (const dependent of new Set(dependents)) {
            const meta = await registry(dependent);
            const newest = meta["dist-tags"].latest;
            const range = meta.versions[newest].peerDependencies?.[name] ?? "no longer a peer";
            line += `\n         peer of ${dependent}@${newest}: ${range}`;
        }
    }
    return line;
}));
console.log(lines.sort().join("\n") || "npm outdated: nothing");

// Versions npm outdated does not look at.
const pinned = [pkg.packageManager, ...Object.values(pkg.scripts)]
    .flatMap((text) => [...(text ?? "").matchAll(/(?<![\w./-])((?:@[\w.-]+\/)?[\w.-]+)@(\d+\.\d+\.\d+)/g)]);
for (const [, name, version] of pinned) {
    const meta = await registry(name);
    const latest = meta["dist-tags"].latest;
    if (latest !== version) {
        console.log(`pinned elsewhere: ${name}  ${version} -> ${latest}  (${step(version, latest)}, ${ageInDays(meta, latest)} days old)`);
    }
}
console.log("overrides:", JSON.stringify(pkg.overrides ?? {}));
```

---

### Quality Checklist
- [ ] `npm run check` passed before the first update and after every group.
- [ ] `git diff package.json` shows only intended lines; exact pins are still exact.
- [ ] No `--force` and no `--legacy-peer-deps` was used.
- [ ] `npm ci` succeeds with the final lock file.
- [ ] The redirected production build passes `addons-linter` and `test:extension`.
- [ ] Nothing was written to the Firefox profile or to `releases/`.
- [ ] Every remaining `npm audit` finding and every version held back is in the report, with a reason.
- [ ] No Playwright and no live test was run; the report says what the user should run.
- [ ] One commit per group, and only after the user agreed.
