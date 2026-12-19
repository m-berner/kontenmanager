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
//   4. Keys passed through wrapper functions. A key argument that is a
//      parameter of the enclosing function (directly, or via a `const` alias of
//      it) makes that function a key wrapper: every call of it — in scripts
//      and in <template>s — is then checked like a translation call, at that
//      parameter's position, recursively (a wrapper of a wrapper).
//
// Fail-closed. A key argument that none of the above resolves — a plain
// `string` built with join()/replace(), read from an untyped field, passed
// through an anonymous callback, or a wrapper that escapes as a value so its
// callers cannot be seen — is returned in `unresolved`/`escapes`, and
// i18n-lint.mjs fails on it unless it is listed, with its reason, in
// UNCHECKED_KEY_SOURCES. So there is no silent blind spot: every key either is
// checked or is a documented exception.
//
// `#`-prefixed values are error-definition codes (ERROR_DEFINITIONS), never
// translation keys — appError() routes them away from i18n by that prefix —
// so they are skipped wherever a key could otherwise be inferred.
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
// Probe for any other call in a <template>, so a wrapper called there is seen.
const PROBE_CALL = "__i18nProbeCall";
const isErrorCode = (key) => key.startsWith("#");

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
declare function ${PROBE_CALL}(_line: number, _call: () => unknown): void;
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

// The index of the ")" closing the call whose "(" is at `start`, or -1.
function closingParen(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === "\"" || c === "`") {
      i = skipQuoted(text, i);
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    if (c === ")" || c === "]" || c === "}") depth--;
    if (depth === 0) return c === ")" ? i : -1;
  }
  return -1;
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

// Calls in a <template>, as probe statements for the virtual file: translation
// calls as PROBE (their key argument is typed in the script's scope), every
// other call as PROBE_CALL (so a key wrapper called from the template is seen).
function templateProbes(sfc) {
  const {text, offset} = templateSection(sfc);
  const probes = [];
  for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(/g)) {
    const open = m.index + m[0].length - 1;
    const line = lineAt(sfc, offset + m.index);
    if (/^\$?tm?$/.test(m[1])) {
      const arg = firstArgument(text, open);
      if (arg) probes.push(`${PROBE}((${arg}), ${line});`);
    } else {
      const close = closingParen(text, open);
      if (close > open) probes.push(`${PROBE_CALL}(${line}, () => (${m[1]}${text.slice(open, close + 1)}));`);
    }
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
 *   literals: {key: string, where: string}[],
 *   unresolved: {where: string, expression: string}[],
 *   escapes: {where: string, name: string}[]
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
  const unresolved = []; // {where, expression}: a key argument nothing resolves
  const escapes = []; // {where, name}: a key wrapper used as a value
  const seenTemplates = new Set();
  const calls = []; // every call expression, for the wrapper pass
  const identifiers = new Map(); // identifier text -> nodes, for escape detection

  const sourceNames = rootNames.filter((n) => n !== shimPath && !n.endsWith(".d.ts"));
  const displayOf = new Map(sourceNames.map((n) => [norm(n), displayPath(root, virtual.get(n)?.source ?? n)]));
  const text = (node) => node.getText(node.getSourceFile());

  // The <template> line a probe stands for, if `node` sits inside one.
  const probeLineOf = (node) => {
    for (let p = node; p; p = p.parent) {
      if (ts.isCallExpression(p) && ts.isIdentifier(p.expression)
        && (p.expression.text === PROBE || p.expression.text === PROBE_CALL)) {
        const lineArg = p.expression.text === PROBE ? p.arguments[1] : p.arguments[0];
        return lineArg && ts.isNumericLiteral(lineArg) ? Number(lineArg.text) : undefined;
      }
    }
    return undefined;
  };
  const where = (node) => {
    const sf = node.getSourceFile();
    const line = probeLineOf(node) ?? sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    return `${displayOf.get(norm(sf.fileName))}:${line}`;
  };

  const unwrap = (node) => {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return node;
  };
  // Also through `as`, `satisfies` and `!`, which change the type, not the value.
  const unwrapValue = (node) => {
    for (;;) {
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)
        || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) {
        node = node.expression;
      } else {
        return node;
      }
    }
  };
  const isStaticText = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  const isConcat = (node) => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
  const concatOperands = (node) => {
    node = unwrap(node);
    return isConcat(node) ? [...concatOperands(node.left), ...concatOperands(node.right)] : [node];
  };

  const addTemplate = (node) => {
    if (seenTemplates.has(node)) return;
    seenTemplates.add(node);
    const parts = [node.head.text];
    const values = [];
    for (const span of node.templateSpans) {
      parts.push(text(span.expression), span.literal.text);
      values.push(literalValues(checker.getTypeAtLocation(span.expression)));
    }
    templates.push({template: text(node).slice(1, -1), where: where(node), parts, values});
  };

  // A key built with `+`, e.g. t("views." + name + "Content.title"), as the
  // same static/expression parts a template literal has: string literals
  // (and template literals inside the chain) give static text, every other
  // operand is an expression resolved by its type. Literal operands are
  // marked so the key-shaped literal check below does not also report a
  // fragment such as "views.home" as a missing key.
  const concatLeaves = new Set();
  const seenConcats = new Set();
  const addConcat = (node) => {
    node = unwrap(node);
    // A call argument is handled at the call; the visit then reaches the
    // same chain again as a plain expression.
    if (seenConcats.has(node)) return;
    seenConcats.add(node);
    const operands = concatOperands(node);
    if (!operands.some((o) => isStaticText(o) || ts.isTemplateExpression(o))) return; // numeric +
    const parts = [""];
    const values = [];
    const addExpression = (expr) => {
      parts.push(text(expr), "");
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
      exact.push({key: parts[0], where: where(node)});
    } else {
      templates.push({template: text(node), where: where(node), parts, values});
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
    const head = isStaticText(first) ? first.text : ts.isTemplateExpression(first) ? first.head.text : "";
    return namespaces.some((ns) => head.startsWith(`${ns}.`));
  };

  // --- Key wrappers -------------------------------------------------------
  // A function that passes one of its parameters on as a key. Its callers
  // supply the real keys, so they are checked at that parameter's position.
  const wrappers = new Map(); // symbol -> {name, nameNode, indexes: Set}
  const wrapperQueue = []; // [{symbol, index}] still to check

  const resolveSymbol = (symbol) =>
    symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

  // The parameter declaration an expression stands for, directly or through
  // a `const` alias (const typedKey = key as KeyType), or null.
  const parameterOf = (expr, depth = 0) => {
    expr = unwrapValue(expr);
    if (!ts.isIdentifier(expr) || depth > 8) return null;
    const decl = resolveSymbol(checker.getSymbolAtLocation(expr))?.valueDeclaration;
    if (!decl) return null;
    if (ts.isParameter(decl)) return decl;
    if (ts.isVariableDeclaration(decl) && decl.initializer
      && ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) {
      return parameterOf(decl.initializer, depth + 1);
    }
    return null;
  };

  // The name a function is called by: its own, or the variable or property
  // it is assigned to. null for an anonymous callback.
  const functionNameNode = (fn) => {
    if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name && ts.isIdentifier(fn.name)) {
      return fn.name;
    }
    let parent = fn.parent;
    while (parent && ts.isParenthesizedExpression(parent)) parent = parent.parent;
    if (parent && (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent))
      && parent.initializer && unwrap(parent.initializer) === fn && ts.isIdentifier(parent.name)) {
      return parent.name;
    }
    return null;
  };

  // True if `arg` is a parameter passed through, and its function's callers
  // are (or will be) checked instead.
  const addWrapperFor = (arg) => {
    const param = parameterOf(arg);
    if (!param || param.dotDotDotToken || !ts.isIdentifier(param.name)) return false;
    const fn = param.parent;
    const nameNode = functionNameNode(fn);
    if (!nameNode) return false;
    // A wrapper named like a translation call (getMessage, resolveMessage)
    // has every caller checked by name already.
    if (CALL_NAMES.has(nameNode.text)) return true;
    const symbol = resolveSymbol(checker.getSymbolAtLocation(nameNode));
    if (!symbol) return false;
    const index = fn.parameters.indexOf(param);
    let wrapper = wrappers.get(symbol);
    if (!wrapper) {
      wrapper = {name: nameNode.text, nameNode, indexes: new Set()};
      wrappers.set(symbol, wrapper);
    }
    if (!wrapper.indexes.has(index)) {
      wrapper.indexes.add(index);
      wrapperQueue.push({symbol, index});
    }
    return true;
  };

  // Checks one key argument: exactly if its value set is known, through its
  // callers if it is a wrapper's parameter, else reports it as unresolved.
  const resolveKeyArg = (arg) => {
    const bare = unwrap(arg);
    if (ts.isTemplateExpression(bare)) {
      addTemplate(bare);
    } else if (isConcat(bare)) {
      addConcat(bare);
    } else if (isStaticText(bare)) {
      if (!isErrorCode(bare.text)) exact.push({key: bare.text, where: where(bare)});
    } else {
      const values = literalValues(checker.getTypeAtLocation(bare));
      if (values) {
        values.filter((key) => !isErrorCode(key))
          .forEach((key) => exact.push({key, where: `${where(bare)} (${text(bare)})`}));
      } else if (!addWrapperFor(bare)) {
        unresolved.push({where: where(bare), expression: text(bare)});
      }
    }
  };

  const calleeName = (call) => {
    const callee = unwrap(call.expression);
    return ts.isIdentifier(callee) ? callee.text
      : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
  };
  const calleeSymbol = (call) => {
    const callee = unwrap(call.expression);
    const node = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
    return node ? resolveSymbol(checker.getSymbolAtLocation(node)) : undefined;
  };

  // --- Pass 1: every file ---------------------------------------------------
  for (const name of sourceNames) {
    const sf = program.getSourceFile(name);
    if (!sf) continue;

    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        const list = identifiers.get(node.text);
        if (list) list.push(node); else identifiers.set(node.text, [node]);
      }
      if (ts.isCallExpression(node)) {
        calls.push(node);
        const callee = calleeName(node);
        if (node.arguments.length > 0 && (CALL_NAMES.has(callee) || callee === PROBE)) {
          resolveKeyArg(node.arguments[0]);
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

  // --- Pass 2: callers of key wrappers (recursively) -------------------------
  while (wrapperQueue.length > 0) {
    const {symbol, index} = wrapperQueue.shift();
    for (const call of calls) {
      if (call.arguments[index] && calleeSymbol(call) === symbol) resolveKeyArg(call.arguments[index]);
    }
  }

  // A wrapper referenced other than by a call (passed as a callback, stored,
  // re-exported under an object) has callers this scan cannot see.
  const isTypeOnly = (node) => {
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isTypeQueryNode(p) || ts.isTypeReferenceNode(p)) return true;
      if (ts.isStatement(p) || ts.isSourceFile(p)) return false;
    }
    return false;
  };
  for (const [symbol, wrapper] of wrappers) {
    for (const node of identifiers.get(wrapper.name) ?? []) {
      if (node === wrapper.nameNode) continue;
      const parent = node.parent;
      if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent)) continue;
      if (ts.isCallExpression(parent) && unwrap(parent.expression) === node) continue;
      if (ts.isPropertyAccessExpression(parent) && parent.name === node
        && ts.isCallExpression(parent.parent) && unwrap(parent.parent.expression) === parent) continue;
      if (isTypeOnly(node)) continue;
      const referenced = ts.isShorthandPropertyAssignment(parent)
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(node);
      if (resolveSymbol(referenced) === symbol) escapes.push({where: where(node), name: wrapper.name});
    }
  }

  return {exact, templates, literals, unresolved, escapes};
}
