import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../design/sourceFiles";

const IGNORED_DIRECTORIES = new Set(["node_modules", ".next", ".git", ".vercel", ".convex", ".claude", ".impeccable", "output", "dist", "test-results", "_generated"]);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return IGNORED_DIRECTORIES.has(entry.name) ? [] : walk(join(dir, entry.name));
    return [join(dir, entry.name)];
  });
}

const files = walk(REPO_ROOT);
const read = (file: string) => readFileSync(file, "utf8");

describe("environment variables", () => {
  it("lists every variable the code reads in .env.example", () => {
    const provided = new Set(["NODE_ENV", "CI", "CONVEX_SITE_URL"]);
    const catalog = read(join(REPO_ROOT, ".env.example"));
    const used = new Set<string>();
    for (const file of files) {
      if (!/\.(ts|tsx|mjs|mts)$/.test(file) || /\.test\.|\/test\/|\/e2e\//.test(file)) continue;
      for (const match of read(file).matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) used.add(match[1]);
    }
    expect(used.size).toBeGreaterThan(10);
    const missing = [...used].filter((name) => !provided.has(name) && !new RegExp(`\\b${name}\\b`).test(catalog));
    expect(missing).toEqual([]);
  });
});

describe("markdown", () => {
  it("only points at files that exist", () => {
    const broken: string[] = [];
    for (const file of files.filter((candidate) => candidate.endsWith(".md"))) {
      const text = read(file);
      const linked = [...text.matchAll(/\]\((?!https?:|mailto:|#)([^)#\s]+)/g)].map((match) => join(dirname(file), match[1]));
      const named = [...text.matchAll(/`((?:src|convex|docs|scripts|test|e2e|lint|local-computer)\/[\w./()[\]-]+\.\w+)`/g)].map((match) => join(REPO_ROOT, match[1]));
      for (const target of [...linked, ...named]) {
        if (!existsSync(target)) broken.push(`${relative(REPO_ROOT, file)} -> ${relative(REPO_ROOT, target)}`);
      }
    }
    expect(broken).toEqual([]);
  });
});

describe("operator docs", () => {
  it("keeps docs/ to facts the code cannot check", () => {
    const allowed = ["operations.md", "zima-controller.md"];
    const present = files
      .filter((file) => file.startsWith(`${join(REPO_ROOT, "docs")}/`) && file.endsWith(".md"))
      .map((file) => relative(join(REPO_ROOT, "docs"), file))
      .sort();
    const extra = present.filter((file) => !allowed.includes(file));
    expect(extra, "docs/ holds operator facts only. Delete a product plan, or add the file here when it records a fact the code cannot check.").toEqual([]);
    expect(present).toEqual(allowed);
  });
});

describe("operator runbook", () => {
  it("only names Convex functions that exist", () => {
    const runbook = join(REPO_ROOT, "docs/operations.md");
    if (!existsSync(runbook)) return;
    const missing = [...read(runbook).matchAll(/\b([a-z][A-Za-z]+):([a-z][A-Za-z]+)\b/g)]
      .filter(([, module]) => existsSync(join(REPO_ROOT, "convex", `${module}.ts`)))
      .filter(([, module, name]) => !new RegExp(`^export const ${name}\\b`, "m").test(read(join(REPO_ROOT, "convex", `${module}.ts`))))
      .map(([reference]) => reference);
    expect(missing).toEqual([]);
  });
});

describe("convex helpers", () => {
  it("defines the undefined-stripping clean helper once", () => {
    const definitions = files
      .filter((file) => file.includes("/convex/") && file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .flatMap((file) =>
        /^export function clean\b|^function clean\b/m.test(read(file)) ? [relative(REPO_ROOT, file)] : [],
      );
    expect(
      definitions,
      "Import clean from convex/catalogReconciliation.ts. A second copy is how undefined-stripping drifted between catalog, intelligence, and recipe sync.",
    ).toEqual(["convex/catalogReconciliation.ts"]);
  });
});
