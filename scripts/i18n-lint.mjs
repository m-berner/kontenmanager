/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import fs from "node:fs";
import path from "node:path";
import fg from "fast-glob";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(ROOT, "src");
const LOCALES_DIR = path.join(SRC_DIR, "adapters", "ui", "_locales");

// Add patterns for files where translations are referenced
const SOURCE_PATTERNS = ["src/**/*.{ts,tsx,js,jsx,vue}"];

// Ignore dynamic/computed keys that the tool can’t resolve reliably
const IGNORE_KEYS = new Set([
  // "components.dialogs.importDatabase.messages.importSuccess"
]);

// Dynamically built keys, e.g. t(`components.dialogs.${props.mode}BookingType.title`).
// Each `${expression}` used inside a key is resolved here to the string-literal
// union type it can hold, read straight from the TypeScript source so the
// lint follows the type: if FormModeType gains a member, every key built from
// it must then exist in every locale. Expressions not listed here are still
// checked, but only as a pattern (see checkDynamicKeys), with a notice.
const DYNAMIC_KEY_VALUES = {
  "props.mode": {file: "src/domain/types/uiLayer/forms.ts", type: "FormModeType"}
};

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

// Reads `export type Name = "a" | "b" | "c";` from a source file.
function readStringUnion(file, typeName) {
  const text = fs.readFileSync(path.join(ROOT, file), "utf-8");
  const m = new RegExp(`type\\s+${typeName}\\s*=\\s*([^;]+);`).exec(text);
  if (!m) throw new Error(`i18n-lint: type ${typeName} not found in ${file}`);
  const members = m[1].split("|").map((part) => part.trim());
  if (!members.every((v) => /^(["'])[^"']*\1$/.test(v))) {
    throw new Error(`i18n-lint: type ${typeName} in ${file} is not a union of string literals`);
  }
  return members.map((v) => v.slice(1, -1));
}

// Template-literal keys inside t/$t/tm/$tm/getMessage/resolveMessage calls.
// Returns [{template, parts: [static, expr, static, expr, ..., static]}].
function extractTemplateKeysFromText(text, file) {
  const out = [];
  const re = /\b(?:\$?tm?|getMessage|resolveMessage)\(\s*`([^`]*)`\s*[),]/g;
  let m;
  while ((m = re.exec(text))) {
    const template = m[1];
    if (!template.includes("${")) continue; // a plain literal, handled elsewhere
    out.push({template, file, parts: template.split(/\$\{\s*([^}]+?)\s*\}/)});
  }
  return out;
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Every combination of the declared values of each expression.
function expandTemplate(parts) {
  let results = [""];
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) {
      results = results.map((r) => r + parts[i]);
    } else {
      const decl = DYNAMIC_KEY_VALUES[parts[i]];
      const values = readStringUnion(decl.file, decl.type);
      results = results.flatMap((r) => values.map((v) => r + v));
    }
  }
  return results;
}

// Checks one template-literal key against the locales. Returns
// {used: Set, errors: string[], notices: string[]}.
function checkDynamicKey(entry, locales) {
  const used = new Set();
  const errors = [];
  const notices = [];
  const localeNames = Object.keys(locales);
  const exprs = entry.parts.filter((_, i) => i % 2 === 1);
  const where = `${entry.file}: \`${entry.template}\``;

  if (exprs.every((e) => e in DYNAMIC_KEY_VALUES)) {
    // Fully declared: every expansion must exist in every locale.
    // A missing key is reported here, with where it is built, and not added
    // to `used`, so the literal-key report below does not list it again.
    for (const key of expandTemplate(entry.parts)) {
      const missingIn = localeNames.filter((locale) => !(key in locales[locale]));
      missingIn.forEach((locale) => errors.push(`[${locale}] ${key}  (built by ${where})`));
      if (missingIn.length === 0) used.add(key);
    }
    return {used, errors, notices};
  }

  // Undeclared: each expression may stand for one key fragment (no dots).
  // The pattern must match at least one key, and the same keys in every locale.
  const undeclared = exprs.filter((e) => !(e in DYNAMIC_KEY_VALUES));
  notices.push(`${where}: \${${undeclared.join("}, ${")}} not declared in DYNAMIC_KEY_VALUES; checked as a pattern only`);
  const pattern = new RegExp("^" + entry.parts.map((part, i) => {
    if (i % 2 === 0) return escapeRegExp(part);
    const decl = DYNAMIC_KEY_VALUES[part];
    return decl
      ? `(?:${readStringUnion(decl.file, decl.type).map(escapeRegExp).join("|")})`
      : "[A-Za-z0-9_]+";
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
  const templates = [];
  const tmRoots = new Set();
  for (const f of files) {
    const text = fs.readFileSync(`${ROOT}/${f}`, "utf-8");
    const keys = extractUsedKeysFromText(text);
    keys.forEach((k) => used.add(k));
    templates.push(...extractTemplateKeysFromText(text, f));
    for (const m of text.matchAll(/\b\$?tm\(\s*(['"])([^'"\\]+)\1\s*\)/g)) tmRoots.add(m[2]);
  }
  // Remove ignored
  for (const k of IGNORE_KEYS) used.delete(k);
  return {used, templates, tmRoots};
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
    .then(({used: usedKeys, templates, tmRoots}) => {
      // Dynamically built keys (template literals) and keys stored as locale
      // values (ContentCard): resolved here, then checked like literal keys.
      const dynamicErrors = [];
      const notices = [];
      for (const entry of templates) {
        const result = checkDynamicKey(entry, locales);
        result.used.forEach((k) => usedKeys.add(k));
        dynamicErrors.push(...result.errors);
        notices.push(...result.notices);
      }
      for (const [key, where] of collectContentKeys(tmRoots, rawGui)) {
        const missingIn = localeNames.filter((locale) => !(key in locales[locale]));
        missingIn.forEach((locale) => dynamicErrors.push(`[${locale}] ${key}  (value of ${where})`));
        if (missingIn.length === 0) usedKeys.add(key);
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

      if (dynamicErrors.length) {
        exitCode = 1;
        console.error(`\nDynamically built or locale-referenced keys missing (${dynamicErrors.length}):`);
        [...new Set(dynamicErrors)].sort().forEach((e) => console.error("  -", e));
      }
      if (notices.length) {
        console.log("\nNotices:");
        notices.forEach((n) => console.log("  -", n));
      }
      console.log(`\nChecked ${templates.length} dynamically built key(s) and the keys in ${tmRoots.size} tm() subtree(s).`);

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
