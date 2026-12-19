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
//      Keys built with `+` are read the same way, as static text and
//      typed expressions.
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

    // A key built with `+`, e.g. t("views." + name + "Content.title"), as the
    // same static/expression parts a template literal has: string literals
    // (and template literals inside the chain) give static text, every other
    // operand is an expression resolved by its type. Literal operands are
    // marked so the key-shaped literal check below does not also report a
    // fragment such as "views.home" as a missing key.
    const concatLeaves = new Set();
    const seenConcats = new Set();
    const isConcat = (node) => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
    const unwrap = (node) => {
      while (ts.isParenthesizedExpression(node)) node = node.expression;
      return node;
    };
    const concatOperands = (node) => {
      node = unwrap(node);
      return isConcat(node) ? [...concatOperands(node.left), ...concatOperands(node.right)] : [node];
    };
    const isStaticText = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
    const addConcat = (node, probeLine) => {
      node = unwrap(node);
      // A call argument is handled at the call, with the right line; the
      // visit then reaches the same chain again as a plain expression.
      if (seenConcats.has(node)) return;
      seenConcats.add(node);
      const operands = concatOperands(node);
      if (!operands.some((o) => isStaticText(o) || ts.isTemplateExpression(o))) return; // numeric +
      const parts = [""];
      const values = [];
      const addExpression = (expr) => {
        parts.push(expr.getText(sf), "");
        values.push(literalValues(checker.getTypeAtLocation(expr)));
      };
      for (const operand of operands) {
        if (isStaticText(operand)) {
          concatLeaves.add(operand);
          parts[parts.length - 1] += operand.text;
        } else if (ts.isTemplateExpression(operand)) {
          seenTemplates.add(operand);
          parts[parts.length - 1] += operand.head.text;
          for (const span of operand.templateSpans) {
            addExpression(span.expression);
            parts[parts.length - 1] += span.literal.text;
          }
        } else {
          addExpression(operand);
        }
      }
      if (parts.length === 1) {
        exact.push({key: parts[0], where: where(node, probeLine)});
      } else {
        templates.push({template: node.getText(sf), where: where(node, probeLine), parts, values});
      }
    };
    // The outermost `+` of a chain whose first operand is a literal starting
    // with a gui.json namespace (a key built outside a call).
    const startsKeyConcat = (node) => {
      if (!isConcat(node)) return false;
      let parent = node.parent;
      while (parent && ts.isParenthesizedExpression(parent)) parent = parent.parent;
      if (parent && isConcat(parent)) return false;
      const first = concatOperands(node)[0];
      const text = isStaticText(first) ? first.text : ts.isTemplateExpression(first) ? first.head.text : "";
      return namespaces.some((ns) => text.startsWith(`${ns}.`));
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
          } else if (isConcat(arg)) {
            addConcat(arg, probeLine);
          } else if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
            exact.push({key: arg.text, where: where(arg, probeLine)});
          } else {
            // Plain `string` (a pass-through wrapper parameter) resolves to
            // null: the literals it carries are found by the literal scan.
            const values = literalValues(checker.getTypeAtLocation(arg));
            values?.forEach((key) => exact.push({key, where: `${where(arg, probeLine)} (${arg.getText(sf)})`}));
          }
        }
      } else if (startsKeyConcat(node)) {
        // A key built outside a call, e.g. const key = "views." + x + ".title".
        addConcat(node);
      } else if (ts.isTemplateExpression(node) && namespaces.some((ns) => node.head.text.startsWith(`${ns}.`))) {
        // A key built outside a call, e.g. const key = `views.${x}.title`.
        addTemplate(node);
      } else if (isStaticText(node) && keyShape.test(node.text) && !concatLeaves.has(node)) {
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
