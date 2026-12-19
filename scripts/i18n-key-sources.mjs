/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

// Type-aware collection of translation keys for i18n-lint.mjs.
//
// The regexes in i18n-lint.mjs see literal keys inside t()/tm()/getMessage()/
// resolveMessage() calls. This module finds what they cannot:
//
//   1. Keys built from template literals, e.g.
//      t(`components.dialogs.${props.mode}BookingType.title`). Every
//      `${expression}` is resolved with the TypeScript type checker to the
//      string-literal values its type allows (props.mode: FormModeType ->
//      "add" | "update"), so every combination can be checked exactly.
//   2. Non-literal key arguments whose type is a union of string literals,
//      e.g. t(titleKey) with titleKey: TranslationKeyType.
//   3. Keys held in plain variables or object fields: every string literal
//      anywhere in the code that has the shape of a gui.json key
//      (`<top-level namespace>.<segment>...`) is reported, whatever it is
//      assigned to. Comments are not code, so they are not scanned.
//
// .vue files are type-checked through a virtual `<name>.vue.ts` copy: the
// <script> blocks keep their exact positions (everything else is blanked),
// and each translation call found in the <template> is appended as a probe
// statement, so its argument is typed in the script's scope.

import fs from "node:fs";
import path from "node:path";
import fg from "fast-glob";
import ts from "typescript";

const CALL_NAMES = new Set(["t", "$t", "tm", "$tm", "getMessage", "resolveMessage"]);
const PROBE = "__i18nProbe";

// Declarations for the Vue compiler macros, which only exist inside an SFC.
const MACRO_SHIM = `
declare function defineProps<T = Record<string, unknown>>(_props?: unknown): T;
declare function withDefaults<T, D>(_props: T, _defaults: D): T;
declare function defineEmits<T = unknown>(_emits?: unknown): T;
declare function defineModel<T = unknown>(..._args: unknown[]): import("vue").Ref<T>;
declare function defineExpose(_exposed?: unknown): void;
declare function defineSlots<T = unknown>(): T;
declare function defineOptions(_options?: unknown): void;
declare function ${PROBE}(_key: unknown, _line: number): void;
`;

// Keeps only the <script> blocks of an SFC, at their original offsets.
function scriptOnly(sfc) {
  let out = sfc.replace(/[^\n]/g, " ");
  for (const m of sfc.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/g)) {
    const start = m.index + m[1].length;
    out = out.slice(0, start) + m[2] + out.slice(start + m[2].length);
  }
  return out;
}

// The <template> section with HTML comments blanked (newlines kept).
function templateSection(sfc) {
  const open = sfc.search(/<template\b[^>]*>/);
  const close = sfc.lastIndexOf("</template>");
  if (open < 0 || close < open) return {text: "", offset: 0};
  const text = sfc.slice(open, close).replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "));
  return {text, offset: open};
}

// The source text of the first argument of the call whose "(" is at `start`.
// Quotes, template literals and nested brackets are skipped over.
function firstArgument(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === "\"" || c === "`") {
      i = skipQuoted(text, i);
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    if (c === ")" || c === "]" || c === "}") depth--;
    if ((depth === 0 && c === ")") || (depth === 1 && c === ",")) {
      return text.slice(start + 1, i).trim();
    }
  }
  return null;
}

function skipQuoted(text, i) {
  const quote = text[i];
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") {
      j++;
    } else if (quote === "`" && text[j] === "$" && text[j + 1] === "{") {
      let depth = 1;
      j += 2;
      for (; j < text.length && depth > 0; j++) {
        if (text[j] === "{") depth++;
        if (text[j] === "}") depth--;
      }
      j--;
    } else if (text[j] === quote) {
      return j;
    }
  }
  return text.length;
}

const lineAt = (text, offset) => text.slice(0, offset).split("\n").length;
const displayPath = (root, file) => path.relative(root, file).split(path.sep).join("/");

// Translation calls in a <template>, as probe statements for the virtual file.
function templateProbes(sfc) {
  const {text, offset} = templateSection(sfc);
  const probes = [];
  for (const m of text.matchAll(/(?<![\w$.])\$?tm?\(/g)) {
    const arg = firstArgument(text, m.index + m[0].length - 1);
    if (arg) probes.push(`${PROBE}((${arg}), ${lineAt(sfc, offset + m.index)});`);
  }
  return probes;
}

// Key-shaped string literals in a <template> outside any probed call,
// e.g. :title-key="'views.x.title'". (Calls are covered by the probes.)
function templateLiterals(sfc, keyShape) {
  const {text, offset} = templateSection(sfc);
  const found = [];
  for (const m of text.matchAll(/(["'])([^"'\s]+)\1/g)) {
    if (keyShape.test(m[2])) found.push({key: m[2], line: lineAt(sfc, offset + m.index)});
  }
  return found;
}

function loadCompilerOptions(root) {
  const configPath = path.join(root, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  return {...parsed.options, noEmit: true, noUnusedLocals: false, noUnusedParameters: false};
}

// All string-literal values a type allows, or null if it allows other strings.
function literalValues(type) {
  if (type.isStringLiteral()) return [type.value];
  if (type.isNumberLiteral()) return [String(type.value)];
  if (type.isUnion()) {
    const values = type.types.map((member) => literalValues(member));
    return values.every((v) => v !== null) ? [...new Set(values.flat())] : null;
  }
  return null;
}

/**
 * @param root - repository root
 * @param namespaces - top-level gui.json keys; a literal `<namespace>.<x>...`
 *   is treated as a translation key
 * @returns {{
 *   exact: {key: string, where: string}[],
 *   templates: {template: string, where: string, parts: string[], values: (string[] | null)[]}[],
 *   literals: {key: string, where: string}[]
 * }}
 *   templates[].parts alternates static text and expression source
 *   (static, expr, static, ...); values[i] is the resolved value list of the
 *   i-th expression, or null if its type is not a union of string literals.
 */
export function collectKeySources(root, namespaces) {
  const keyShape = new RegExp(`^(?:${namespaces.join("|")})(?:\\.[A-Za-z0-9_]+)+$`);
  const files = fg.sync(["src/**/*.{ts,vue}"], {cwd: root, ignore: ["**/*.d.ts"]})
    .map((f) => path.join(root, f));

  const virtual = new Map(); // virtual path -> {text, source}
  const literals = [];
  for (const file of files.filter((f) => f.endsWith(".vue"))) {
    const sfc = fs.readFileSync(file, "utf-8");
    const text = `${scriptOnly(sfc)}\n${templateProbes(sfc).join("\n")}\n`;
    virtual.set(`${file}.ts`, {text, source: file});
    for (const {key, line} of templateLiterals(sfc, keyShape)) {
      literals.push({key, where: `${displayPath(root, file)}:${line}`});
    }
  }
  const shimPath = path.join(root, "src", "__i18n_lint_macros__.d.ts");
  virtual.set(shimPath, {text: MACRO_SHIM, source: shimPath});

  const options = loadCompilerOptions(root);
  const host = ts.createCompilerHost(options);
  const norm = (f) => path.normalize(f);
  const virtualByNorm = new Map([...virtual].map(([k, v]) => [norm(k), v]));
  const {fileExists, readFile, getSourceFile} = host;
  host.fileExists = (f) => virtualByNorm.has(norm(f)) || fileExists.call(host, f);
  host.readFile = (f) => virtualByNorm.get(norm(f))?.text ?? readFile.call(host, f);
  host.getSourceFile = (f, lang, ...rest) => {
    const v = virtualByNorm.get(norm(f));
    return v
      ? ts.createSourceFile(f, v.text, lang, true, ts.ScriptKind.TS)
      : getSourceFile.call(host, f, lang, ...rest);
  };

  const rootNames = [
    ...files.filter((f) => f.endsWith(".ts")),
    ...virtual.keys(),
    ...fg.sync(["src/**/*.d.ts"], {cwd: root}).map((f) => path.join(root, f))
  ];
  const program = ts.createProgram(rootNames, options, host);
  const checker = program.getTypeChecker();

  const exact = [];
  const templates = [];
  const seenTemplates = new Set();

  for (const name of rootNames) {
    if (name === shimPath || name.endsWith(".d.ts")) continue;
    const sf = program.getSourceFile(name);
    if (!sf) continue;
    const display = displayPath(root, virtual.get(name)?.source ?? name);
    const where = (node, probeLine) =>
      `${display}:${probeLine ?? sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;

    const addTemplate = (node, probeLine) => {
      if (seenTemplates.has(node)) return;
      seenTemplates.add(node);
      const parts = [node.head.text];
      const values = [];
      for (const span of node.templateSpans) {
        parts.push(span.expression.getText(sf), span.literal.text);
        values.push(literalValues(checker.getTypeAtLocation(span.expression)));
      }
      templates.push({template: node.getText(sf).slice(1, -1), where: where(node, probeLine), parts, values});
    };

    const visit = (node) => {
      if (ts.isCallExpression(node) && node.arguments.length > 0) {
        const callee = ts.isIdentifier(node.expression)
          ? node.expression.text
          : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : "";
        if (CALL_NAMES.has(callee) || callee === PROBE) {
          let arg = node.arguments[0];
          while (ts.isParenthesizedExpression(arg)) arg = arg.expression;
          const probeLine = callee === PROBE && node.arguments[1] && ts.isNumericLiteral(node.arguments[1])
            ? Number(node.arguments[1].text)
            : undefined;
          if (ts.isTemplateExpression(arg)) {
            addTemplate(arg, probeLine);
          } else if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
            exact.push({key: arg.text, where: where(arg, probeLine)});
          } else {
            // Plain `string` (a pass-through wrapper parameter) resolves to
            // null: the literals it carries are found by the literal scan.
            const values = literalValues(checker.getTypeAtLocation(arg));
            values?.forEach((key) => exact.push({key, where: `${where(arg, probeLine)} (${arg.getText(sf)})`}));
          }
        }
      } else if (ts.isTemplateExpression(node) && namespaces.some((ns) => node.head.text.startsWith(`${ns}.`))) {
        // A key built outside a call, e.g. const key = `views.${x}.title`.
        addTemplate(node);
      } else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && keyShape.test(node.text)) {
        const parent = node.parent;
        const isImport = parent && (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent));
        if (!isImport) literals.push({key: node.text, where: where(node)});
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  return {exact, templates, literals};
}
