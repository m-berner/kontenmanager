/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {describe, expect, it} from "vitest";
import {readdirSync, readFileSync, statSync} from "node:fs";
import path from "node:path";
import ts from "typescript";

function walkFiles(rootDir: string, exts: string[]): string[] {
    const out: string[] = [];

    function walk(dir: string) {
        for (const entry of readdirSync(dir)) {
            const full = path.join(dir, entry);
            const st = statSync(full);
            if (st.isDirectory()) {
                walk(full);
                continue;
            }
            if (exts.some((e) => full.endsWith(e))) out.push(full);
        }
    }

    walk(rootDir);
    return out;
}

function norm(p: string) {
    return p.replace(/\\/g, "/");
}

function isTestFile(file: string) {
    return file.endsWith(".test.ts") || file.endsWith(".spec.ts");
}

function extractVueScripts(vueText: string): string[] {
    const scripts: string[] = [];
    const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
    for (const m of vueText.matchAll(re)) {
        scripts.push(m[1] ?? "");
    }
    return scripts;
}

function getImportSpecifiers(text: string, fileName: string): string[] {
    const sf = ts.createSourceFile(
        fileName,
        text,
        ts.ScriptTarget.ESNext,
        /*setParentNodes*/ false,
        fileName.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.TSX
    );

    const out: string[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node)) {
            const spec = node.moduleSpecifier;
            if (ts.isStringLiteral(spec)) out.push(spec.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
}

function getAllImports(file: string, text: string): string[] {
    if (file.endsWith(".vue")) {
        return extractVueScripts(text).flatMap((s, idx) =>
            getImportSpecifiers(s, `${file}::script${idx}`)
        );
    }
    return getImportSpecifiers(text, file);
}

/**
 * Imports of every non-test `.ts`/`.vue` file under src/, parsed once and
 * shared by the tests below; each used to walk and parse the tree itself.
 */
const importsByFile: Map<string, string[]> = new Map(
    walkFiles("src", [".ts", ".vue"])
        .filter((file) => !isTestFile(file))
        .map((file) => [norm(file), getAllImports(file, readFileSync(file, "utf8"))])
);

/** The parsed files under `root` (a src/-relative path, forward slashes). */
const filesUnder = (root: string, ext?: string) =>
    [...importsByFile.entries()].filter(([file]) => file.startsWith(`${root}/`) && (!ext || file.endsWith(ext)));

// The file walk and parse take ~0.5s alone, but several seconds when the whole
// suite runs under coverage next to the mounted Vuetify tests, which once
// pushed the default 5s timeout. It is not a hang detector, so it gets room.
describe("Architecture", {timeout: 30_000}, () => {
    it("UI code must not import concrete driven services (except types)", () => {
        const uiRoots = ["src/adapters/ui/components", "src/adapters/ui/views", "src/adapters/ui/composables", "src/adapters/ui/plugins"];
        const bad: string[] = [];

        for (const root of uiRoots) {
            for (const [file, imports] of filesUnder(root)) {
                for (const spec of imports) {
                    if (!spec.startsWith("@/adapters/driven/")) continue;
                    const servicePath = spec.slice("@/adapters/driven/".length);
                    if (servicePath === "types") continue;
                    bad.push(`${file} -> ${spec}`);
                }
            }
        }

        expect(bad, bad.join("\n")).toEqual([]);
    });

    it("Only entrypoints/driven may import the DI container", () => {
        const bad: string[] = [];

        for (const [n, imports] of importsByFile) {
            if (!imports.includes("@/adapters/container")) continue;

            if (
                n.startsWith("src/adapters/container") ||
                n.startsWith("src/adapters/driven/") ||
                n.startsWith("src/adapters/ui/entrypoints/") ||
                n.startsWith("tests/unit/")
            ) {
                continue;
            }

            bad.push(n);
        }

        expect(bad, bad.join("\n")).toEqual([]);
    });

    it("Usecases must not import Vue, Pinia, or the adapters layer", () => {
        const bad: string[] = [];

        for (const [n, imports] of filesUnder("src/app/usecases", ".ts")) {
            for (const spec of imports) {
                if (spec === "vue" || spec.startsWith("vue/")) bad.push(`${n} imports vue -> ${spec}`);
                if (spec === "pinia" || spec.startsWith("pinia/")) bad.push(`${n} imports pinia -> ${spec}`);

                // Dependencies point inward (adapters -> app -> domain), so the
                // app layer must not reach outward into adapters at all.
                //
                // This replaces an earlier `@/app/stores/` check that could
                // never fire: stores live at `@/adapters/ui/stores/`, and
                // `src/app/stores/` has never existed, so the rule silently
                // enforced nothing. Matching on the whole adapters layer is
                // both correct and strictly broader than the store-only intent.
                if (spec.startsWith("@/adapters/")) bad.push(`${n} imports adapters -> ${spec}`);
            }
        }

        expect(bad, bad.join("\n")).toEqual([]);
    });
});
