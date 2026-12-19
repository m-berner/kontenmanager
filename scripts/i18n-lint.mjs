/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import fs from "node:fs";
import path from "node:path";
import fg from "fast-glob";
import {collectKeySources} from "./i18n-key-sources.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(ROOT, "src");
const LOCALES_DIR = path.join(SRC_DIR, "adapters", "ui", "_locales");

// Add patterns for files where translations are referenced
const SOURCE_PATTERNS = ["src/**/*.{ts,tsx,js,jsx,vue}"];

// Ignore dynamic/computed keys that the tool can’t resolve reliably
const IGNORE_KEYS = new Set([
  // "components.dialogs.importDatabase.messages.importSuccess"
]);

// Key arguments the type checker cannot pin to a fixed set of keys, and why
// each is still safe. Anything else that cannot be resolved — a key built with
// join()/replace(), read from an untyped field, a template literal with a
// plain-`string` part, a key wrapper used as a value — fails the lint, so a
// new blind spot cannot slip in unnoticed. Matched by file and argument text
// (not line, which shifts); an entry that matches nothing fails the lint too,
// so this list cannot go stale.
const UNCHECKED_KEY_SOURCES = [
  {
    file: "src/adapters/driven/browserAdapter.ts",
    expression: "code",
    reason: "an AppError's code read back for display; appError() is a key wrapper, so its key was checked at the appError() call"
  },
  {
    file: "src/adapters/ui/components/ContentCard.vue",
    expression: "content",
    reason: "a tm() data field used as a key; every such value is checked below (collectContentKeys)"
  },
  {
    file: "src/adapters/ui/components/ContentCard.vue",
    expression: "item.subTitle",
    reason: "a tm() data field used as a key; every such value is checked below (collectContentKeys)"
  }
];

// ContentCard (src/adapters/ui/components/ContentCard.vue) treats these fields
// of tm() data as translation keys when they look like one, and resolves them
// with t()/tm() at runtime. Must match its TRANSLATION_KEY_PATTERN.
const CONTENT_KEY_FIELDS = new Set(["subTitle", "content", "details"]);
const TRANSLATION_KEY_PATTERN = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

function flatten(obj, prefix = "") {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      Object.assign(out, flatten(v, key));
    } else {
      out[key] = String(v);
    }
  }
  return out;
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A key exists if it is a leaf, or a subtree that tm() can return.
function hasKey(leaves, key) {
  return key in leaves || subtreesOf(leaves).has(key);
}

const subtreeCache = new WeakMap();
function subtreesOf(leaves) {
  if (!subtreeCache.has(leaves)) {
    const subtrees = new Set();
    for (const key of Object.keys(leaves)) {
      const segments = key.split(".");
      for (let i = 1; i < segments.length; i++) subtrees.add(segments.slice(0, i).join("."));
    }
    subtreeCache.set(leaves, subtrees);
  }
  return subtreeCache.get(leaves);
}

// Every combination of the resolved values of a template's expressions.
function expandTemplate(entry) {
  let results = [""];
  entry.parts.forEach((part, i) => {
    results = i % 2 === 0
      ? results.map((r) => r + part)
      : results.flatMap((r) => entry.values[(i - 1) / 2].map((v) => r + v));
  });
  return results;
}

// Checks one template-literal key against the locales. Returns
// {used: Set, errors: string[], notices: string[]}. A template with a part not
// typed as a string-literal union is checked as a pattern only, and is an
// error unless `allowed` (it is listed in UNCHECKED_KEY_SOURCES).
function checkDynamicKey(entry, locales, allowed) {
  const used = new Set();
  const errors = [];
  const notices = [];
  const localeNames = Object.keys(locales);
  const where = `${entry.where}: \`${entry.template}\``;

  if (entry.values.every((v) => v !== null)) {
    // Every expression's type is a union of string literals: every expansion
    // must exist in every locale. A missing key is reported here, with where
    // it is built, and not added to `used`, so the literal-key report below
    // does not list it again.
    for (const key of expandTemplate(entry)) {
      const missingIn = localeNames.filter((locale) => !hasKey(locales[locale], key));
      missingIn.forEach((locale) => errors.push(`[${locale}] ${key}  (built by ${where})`));
      if (missingIn.length === 0) used.add(key);
    }
    return {used, errors, notices};
  }

  // An expression typed as a plain string: it may stand for one key fragment
  // (no dots). The pattern must match at least one key, and the same keys in
  // every locale.
  const unresolved = entry.parts.filter((_, i) => i % 2 === 1 && entry.values[(i - 1) / 2] === null);
  const message = `${where}: \${${unresolved.join("}, ${")}} is not typed as a union of string literals`;
  if (allowed) {
    notices.push(`${message}; checked as a pattern only (listed in UNCHECKED_KEY_SOURCES)`);
  } else {
    errors.push(`${message}; type it as a union of string literals, or list it in UNCHECKED_KEY_SOURCES with a reason`);
  }
  const pattern = new RegExp("^" + entry.parts.map((part, i) => {
    if (i % 2 === 0) return escapeRegExp(part);
    const values = entry.values[(i - 1) / 2];
    return values ? `(?:${values.map(escapeRegExp).join("|")})` : "[A-Za-z0-9_]+";
  }).join("") + "$");
  const matched = {};
  for (const locale of localeNames) {
    matched[locale] = Object.keys(locales[locale]).filter((k) => pattern.test(k));
    matched[locale].forEach((k) => used.add(k));
  }
  for (const locale of localeNames) {
    if (matched[locale].length === 0) {
      errors.push(`[${locale}] no key matches ${where}`);
    }
    for (const key of used) {
      if (!matched[locale].includes(key)) errors.push(`[${locale}] ${key}  (matched by ${where} in another locale)`);
    }
  }
  return {used, errors, notices};
}

// Keys stored as locale VALUES: fields of tm('literal') data that ContentCard
// resolves at runtime. Read from the raw JSON, since flatten() keeps arrays
// (e.g. paragraphs) as single leaves.
function collectContentKeys(tmRoots, rawLocales) {
  const found = new Map(); // key -> where
  const getPath = (obj, dotted) =>
    dotted.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), obj);
  const walk = (node, where) => {
    if (Array.isArray(node)) {
      node.forEach((child, i) => walk(child, `${where}[${i}]`));
    } else if (node && typeof node === "object") {
      for (const [field, value] of Object.entries(node)) {
        const values = Array.isArray(value) ? value : [value];
        if (CONTENT_KEY_FIELDS.has(field)) {
          for (const v of values) {
            if (typeof v === "string" && TRANSLATION_KEY_PATTERN.test(v)) found.set(v, `${where}.${field}`);
          }
        }
        if (value && typeof value === "object") walk(value, `${where}.${field}`);
      }
    }
  };
  for (const [locale, raw] of Object.entries(rawLocales)) {
    for (const root of tmRoots) walk(getPath(raw, root), `[${locale}] ${root}`);
  }
  return found;
}

// Extract keys used in code/templates
function extractUsedKeysFromText(text) {
  const found = new Set();

  // t('key') or t("key") or $t('key') or $tm('key')
  const reT = /\b\$?tm?\(\s*(['"])([^'"\\]+)\1\s*[),]/g;
  // <i18n-t keypath="key"> in templates
  const reI18nT = /<i18n-t[^>]*\skeypath=(["'])([^"']+)\1/gi;
  // getMessage('key') or getMessage("key")
  const reGetMessage = /\bgetMessage\(\s*(['"])([^'"\\]+)\1\s*[),]/g;
  // resolveMessage('key') or resolveMessage("key")
  const reResolveMessage = /\bresolveMessage\(\s*(['"])([^'"\\]+)\1\s*[),]/g;
  // TRANSLATION_KEYS object values: PROPERTY_NAME: "translation.key.path"
  // Matches: TRANSLATION_KEYS = { ... } or export const TRANSLATION_KEYS: Type = { ... }
  const reTranslationKeys = /TRANSLATION_KEYS\s*(?::\s*\w+)?\s*=\s*\{[^}]*}/gs;
  const reKeyValue = /:\s*["']([^"']+)["']/g;
  // Direct string literals matching xx_* pattern (for messages.json keys)
  // Used in places like: new AppError("xx_browser_language", ...)
  const reMessageKeys = /["']xx_[a-zA-Z_]+["']/g;

  for (const re of [reT, reI18nT, reGetMessage, reResolveMessage]) {
    let m;
    while ((m = re.exec(text))) {
      const key = m[2];
      if (!key.includes("${")) {
        found.add(key);
      }
    }
  }

  // Extract keys from TRANSLATION_KEYS objects
  let match;
  while ((match = reTranslationKeys.exec(text))) {
    const objText = match[0];
    let keyMatch;
    while ((keyMatch = reKeyValue.exec(objText))) {
      const key = keyMatch[1];
      if (!key.includes("${")) {
        found.add(key);
      }
    }
  }

  // Extract xx_* message keys
  let msgMatch;
  while ((msgMatch = reMessageKeys.exec(text))) {
    const key = msgMatch[0].slice(1, -1); // Remove quotes
    found.add(key);
  }

  return found;
}

async function collectUsedKeys() {
  const files = await fg(SOURCE_PATTERNS, { dot: false, cwd: ROOT });
  const used = new Set();
  const tmRoots = new Set();
  for (const f of files) {
    const text = fs.readFileSync(`${ROOT}/${f}`, "utf-8");
    const keys = extractUsedKeysFromText(text);
    keys.forEach((k) => used.add(k));
    for (const m of text.matchAll(/\b\$?tm\(\s*(['"])([^'"\\]+)\1\s*\)/g)) tmRoots.add(m[2]);
  }
  // Remove ignored
  for (const k of IGNORE_KEYS) used.delete(k);
  return {used, tmRoots};
}

function loadLocales() {
  const localeDirs = fs.readdirSync(LOCALES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory());
  const locales = {};
  const rawGui = {};
  for (const dir of localeDirs) {
    const locale = dir.name; // e.g., de or en
    const guiFile = path.join(LOCALES_DIR, locale, "gui.json");
    const messagesFile = path.join(LOCALES_DIR, locale, "messages.json");

    const combined = {};

    if (fs.existsSync(guiFile)) {
      const data = readJson(guiFile);
      rawGui[locale] = data;
      Object.assign(combined, flatten(data));
    }

    // Load messages.json (Chrome extension format with "message" property)
    if (fs.existsSync(messagesFile)) {
      const messagesData = readJson(messagesFile);
      // Extract keys from messages.json (the keys themselves are what's used in code)
      for (const key of Object.keys(messagesData)) {
        combined[key] = messagesData[key].message || "";
      }
    }

    locales[locale] = combined;
  }
  return {locales, rawGui};
}

function main() {
  const {locales, rawGui} = loadLocales();
  const localeNames = Object.keys(locales);
  if (localeNames.length === 0) {
    console.error("No locale files found in", LOCALES_DIR);
    process.exit(1);
  }

  collectUsedKeys()
    .then(({used: usedKeys, tmRoots}) => {
      // Keys the regexes above cannot see, found with the TypeScript type
      // checker (see i18n-key-sources.mjs): template-literal keys, typed
      // non-literal arguments, and key-shaped literals held in variables.
      const namespaces = Object.keys(Object.values(rawGui)[0] ?? {});
      const {exact, templates, literals, unresolved, escapes} = collectKeySources(ROOT, namespaces);

      const dynamicErrors = [];
      const notices = [];

      // Fail closed: a key source that cannot be checked must be listed, with
      // its reason, in UNCHECKED_KEY_SOURCES.
      const uncheckedErrors = [];
      const allowlistHits = new Map(UNCHECKED_KEY_SOURCES.map((entry) => [entry, 0]));
      const isAllowed = (where, expression) => {
        const file = where.replace(/:\d+$/, "");
        const entry = UNCHECKED_KEY_SOURCES.find((e) => e.file === file && e.expression === expression);
        if (entry) allowlistHits.set(entry, allowlistHits.get(entry) + 1);
        return Boolean(entry);
      };
      for (const {where, expression} of unresolved) {
        if (!isAllowed(where, expression)) {
          uncheckedErrors.push(`${where}: key argument \`${expression}\` is a plain string; type it as a union of string literals, or list it in UNCHECKED_KEY_SOURCES with a reason`);
        }
      }
      for (const {where, name} of escapes) {
        if (!isAllowed(where, name)) {
          uncheckedErrors.push(`${where}: key wrapper \`${name}\` is used as a value, so its callers cannot be checked; call it directly, or list it in UNCHECKED_KEY_SOURCES with a reason`);
        }
      }
      // A key the regexes already collected is reported (if missing) by the
      // literal-key report below; checking it here too would list it twice.
      const literalKeys = new Set(usedKeys);
      const checkKey = (key, where) => {
        if (literalKeys.has(key)) return;
        const missingIn = localeNames.filter((locale) => !hasKey(locales[locale], key));
        missingIn.forEach((locale) => dynamicErrors.push(`[${locale}] ${key}  (${where})`));
        if (missingIn.length === 0) usedKeys.add(key);
      };
      for (const {key, where} of exact) {
        if (!key.includes("${")) checkKey(key, `used at ${where}`);
      }
      for (const {key, where} of literals) checkKey(key, `literal at ${where}`);
      for (const entry of templates) {
        const result = checkDynamicKey(entry, locales, isAllowed(entry.where, entry.template));
        result.used.forEach((k) => usedKeys.add(k));
        dynamicErrors.push(...result.errors);
        notices.push(...result.notices);
      }
      for (const [key, where] of collectContentKeys(tmRoots, rawGui)) {
        checkKey(key, `value of ${where}`);
      }

      // Missing keys: used in code but not present in any locale or at least one locale
      const missingByLocale = {};
      for (const locale of localeNames) missingByLocale[locale] = [];

      for (const key of usedKeys) {
        for (const locale of localeNames) {
          if (!(key in locales[locale])) {
            missingByLocale[locale].push(key);
          }
        }
      }

      // Unused keys: present in locales but never used
      const unusedByLocale = {};
      for (const locale of localeNames) {
        const allKeys = Object.keys(locales[locale]);
        unusedByLocale[locale] = allKeys.filter((k) => !usedKeys.has(k));
      }

      let exitCode = 0;

      for (const [entry, hits] of allowlistHits) {
        if (hits === 0) {
          uncheckedErrors.push(`UNCHECKED_KEY_SOURCES entry ${entry.file} \`${entry.expression}\` matches nothing any more; remove it`);
        }
      }
      if (uncheckedErrors.length) {
        exitCode = 1;
        console.error(`\nKey sources that cannot be checked (${uncheckedErrors.length}):`);
        uncheckedErrors.forEach((e) => console.error("  -", e));
      }

      if (dynamicErrors.length) {
        exitCode = 1;
        console.error(`\nKeys missing that are built, typed, held in variables or locale-referenced (${new Set(dynamicErrors).size}):`);
        [...new Set(dynamicErrors)].sort().forEach((e) => console.error("  -", e));
      }
      if (notices.length) {
        console.log("\nNotices:");
        notices.forEach((n) => console.log("  -", n));
      }
      console.log(`\nChecked ${templates.length} dynamically built key(s), ${exact.length} typed call argument(s), ${literals.length} key-shaped literal(s) and the keys in ${tmRoots.size} tm() subtree(s); ${UNCHECKED_KEY_SOURCES.length} documented unchecked source(s).`);

      // Report
      for (const locale of localeNames) {
        const miss = missingByLocale[locale];
        const unused = unusedByLocale[locale];

        if (miss.length) {
          exitCode = 1;
          console.error(`\n[${locale}] Missing keys (${miss.length}):`);
          miss.sort().forEach((k) => console.error("  -", k));
        }

        // Unused are non-fatal by default; make fatal via a flag if you want
        if (unused.length) {
          console.log(`\n[${locale}] Unused keys (${unused.length}):`);
          unused.sort().forEach((k) => console.log("  -", k));
        }
      }

      if (exitCode !== 0) {
        console.error("\n✖ i18n issues found.");
      } else {
        console.log("\n✔ i18n check passed.");
      }
      process.exit(exitCode);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

main();
