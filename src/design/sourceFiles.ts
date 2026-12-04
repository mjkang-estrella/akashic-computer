import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SRC = join(REPO_ROOT, "src");

export type SourceFile = { path: string; text: string };

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

/** Non-test source under src/, with paths relative to src/. */
export function sourceFiles(extensions: string[]): SourceFile[] {
  return walk(SRC)
    .filter((file) => extensions.some((extension) => file.endsWith(extension)) && !/\.test\.tsx?$/.test(file))
    .map((file) => ({ path: relative(SRC, file), text: readFileSync(file, "utf8") }));
}

/** Every match of `pattern` as "path:line  text", skipping files for which `skip` is true. */
export function occurrences(files: SourceFile[], pattern: RegExp, skip: (path: string) => boolean = () => false): string[] {
  const found: string[] = [];
  for (const file of files) {
    if (skip(file.path)) continue;
    file.text.split("\n").forEach((line, index) => {
      for (const match of line.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`))) {
        found.push(`${file.path}:${index + 1}  ${match[0]}`);
      }
    });
  }
  return found;
}
