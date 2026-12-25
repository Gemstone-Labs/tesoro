import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Next sends the client code of the root layout and the root not-found page with every route. The public pages (front page,
 * docs, legal, shared wins) must not make a visitor download the wallet and chain libraries, so nothing they send may import them.
 * Load such code with `next/dynamic` from a "use client" file instead: it is fetched only when it renders.
 */
const APP_ONLY = ["@privy-io/react-auth", "@solana/web3.js", "@solana/kit", "@coral-xyz/anchor", "@magicblock-labs/ephemeral-rollups-sdk"];

const SRC = resolve(__dirname, "..");

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return routeFiles(p);
    return /^(page|layout|not-found|error|loading|template)\.tsx$/.test(e.name) ? [p] : [];
  });
}

/** A source file, a package name, or null for a stylesheet or image. */
function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith("@/") && !spec.startsWith(".")) return spec;
  const base = spec.startsWith("@/") ? join(SRC, spec.slice(2)) : resolve(dirname(from), spec);
  return [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((p) => existsSync(p) && statSync(p).isFile() && /\.tsx?$/.test(p)) ?? null;
}

interface Module {
  directive: string | null;
  imports: string[];
  dynamicImports: string[];
}

const modules = new Map<string, Module>();

function read(file: string): Module {
  const known = modules.get(file);
  if (known) return known;
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const hasDynamic = text.includes("import(");
  const first = source.statements[0];
  const directive = first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) ? first.expression.text : null;
  const parsed: Module = { directive, imports: [], dynamicImports: [] };
  const add = (list: string[], spec: ts.Expression | undefined) => {
    const target = spec && ts.isStringLiteral(spec) ? resolveImport(file, spec.text) : null;
    if (target) list.push(target);
  };
  const typeOnly = (names: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) => names.length > 0 && names.every((n) => n.isTypeOnly);
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const erased = clause?.isTypeOnly || (!!clause && !clause.name && !!named && ts.isNamedImports(named) && typeOnly(named.elements));
      if (!erased) add(parsed.imports, node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly && !(node.exportClause && ts.isNamedExports(node.exportClause) && typeOnly(node.exportClause.elements))) add(parsed.imports, node.moduleSpecifier);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(parsed.dynamicImports, node.arguments[0]);
    }
    if (hasDynamic || node === source) ts.forEachChild(node, visit);
  };
  visit(source);
  modules.set(file, parsed);
  return parsed;
}

/** The import chain by which `entry` sends an app-only library to the browser, or null. */
function appCodeSentBy(entry: string): string | null {
  const queue = [{ file: entry, client: false, chain: [relative(SRC, entry)] }];
  const seen = new Set<string>();
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { directive, imports, dynamicImports } = read(next.file);
    if (directive === "use server") continue;
    const client = next.client || directive === "use client";
    // A server component's import() is not split: its client code is sent with the page.
    for (const target of client ? imports : [...imports, ...dynamicImports]) {
      const isFile = target.startsWith("/");
      const chain = [...next.chain, isFile ? relative(SRC, target) : target];
      if (!isFile) {
        if (client && APP_ONLY.some((p) => target === p || target.startsWith(`${p}/`))) return chain.join(" > ");
        continue;
      }
      const key = `${client}:${target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ file: target, client, chain });
    }
  }
  return null;
}

const PUBLIC = [
  join(SRC, "app/layout.tsx"),
  join(SRC, "app/not-found.tsx"),
  ...["(marketing)", "(docs)", "(legal)"].flatMap((group) => routeFiles(join(SRC, "app", group))),
];

describe("public pages send no wallet or chain code", () => {
  it.each(PUBLIC.map((file) => [relative(SRC, file), file]))("%s", (_, file) => {
    expect(appCodeSentBy(file)).toBeNull();
  });

  it("the scan does find it in the app itself", () => {
    expect(appCodeSentBy(join(SRC, "app/(app)/layout.tsx"))).toContain("AccountProvider");
  });
});
