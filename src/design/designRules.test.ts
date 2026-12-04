import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { occurrences, REPO_ROOT, sourceFiles } from "./sourceFiles";

const components = sourceFiles([".tsx", ".ts"]);
const styles = sourceFiles([".css"]);

/** Renderers that draw images rather than interface, so they carry literal sizes and colors. */
const isImageRenderer = (path: string) =>
  /(opengraph-image|twitter-image|icon)\.tsx$/.test(path) || path.startsWith("components/brand/");

const MINIMUM_TEXT_PX = 11;

describe("type", () => {
  it(`never sets interface text below ${MINIMUM_TEXT_PX}px`, () => {
    const sizes = [
      ...occurrences(components, /text-\[(\d*\.?\d+)(px|rem)\]/, isImageRenderer),
      ...occurrences(components, /fontSize[=:]\s*\{?["']?(\d*\.?\d+)(px|rem)?/, isImageRenderer),
      ...occurrences(styles, /font-size:\s*(\d*\.?\d+)(px|rem)/),
    ];
    const tooSmall = sizes.filter((found) => {
      const [, value, unit] = /(\d*\.?\d+)(px|rem)?\]?$/.exec(found)!;
      return Number(value) * (unit === "rem" ? 16 : 1) < MINIMUM_TEXT_PX;
    });
    expect(sizes.length).toBeGreaterThan(100);
    expect(tooSmall).toEqual([]);
  });
});

describe("surfaces", () => {
  it("keeps shadows to the two overlays that sit above the catalog", () => {
    const shadows = [
      ...occurrences(components, /(?<![\w-])shadow(?:-[\w[\]/.()#%,-]+)?(?![\w-])/),
      ...occurrences(styles, /box-shadow:\s*(?!none)[^;]+/),
    ].map((found) => found.replace(/:\d+ .*/, ""));
    expect(shadows.sort()).toEqual([
      "app/globals.css", // comparison drawer, entering
      "app/globals.css", // comparison drawer, resting
      "components/atlas/CompareDrawer.tsx",
      "components/atlas/ModelCatalogView.tsx", // mobile filter sheet
    ]);
  });

  it("uses no gradients, glass blur or gradient text", () => {
    const decoration = /\bbg-(?:gradient|linear|radial|conic)-|(?:linear|radial|conic)-gradient\(|backdrop-blur|backdrop-filter|bg-clip-text|background-clip:\s*text/;
    expect([...occurrences(components, decoration), ...occurrences(styles, decoration)]).toEqual([]);
  });
});

describe("color", () => {
  it("takes interface colors from tokens, not literal hex values", () => {
    const hex = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/i;
    const literals = occurrences(components, hex, (path) => isImageRenderer(path) || path === "lib/atlas/brands.ts");
    expect(literals).toEqual([]);
  });

  it("uses company colors only for release timeline marks", () => {
    const users = components.filter((file) => /\bfamilyBrand\b/.test(file.text)).map((file) => file.path);
    expect(users.sort()).toEqual(["components/atlas/ReleaseTimeline.tsx", "lib/atlas/brands.ts"]);
  });

  it("keeps DESIGN.md color tokens equal to the stylesheet's", () => {
    const designPath = join(REPO_ROOT, "DESIGN.md");
    if (!existsSync(designPath)) return;
    const documented = Object.fromEntries(
      [...readFileSync(designPath, "utf8").split("\n---")[0].matchAll(/^ {2}([a-z-]+): "(#[0-9a-f]{6})"$/gm)].map((match) => [match[1], match[2]]),
    );
    const css = styles.find((file) => file.path === "app/globals.css")!.text;
    const variable = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(css)?.[1];
    const cssName: Record<string, string> = {
      paper: "background", ink: "foreground", "panel-subtle": "panel-2", verified: "verify",
      "verified-soft": "verify-soft", metadata: "meta", "metadata-soft": "meta-soft",
    };
    expect(Object.keys(documented).length).toBeGreaterThan(10);
    for (const [token, value] of Object.entries(documented)) {
      expect({ token, value: variable(cssName[token] ?? token) }).toEqual({ token, value });
    }
  });
});

describe("neutral evidence", () => {
  it("never labels a model, artifact or file as the one to choose", () => {
    const verdict =
      /\b(?:recommended|best|top|ideal|perfect|winning)\s+(?:model|artifact|quant\w*|pick|choice|option|file|build|download)s?\b|\b(?:our pick|top pick|we recommend|editor'?s choice)\b|(?<!no (?:established|universal|clear) )\bwinner\b/i;
    expect(occurrences(components, verdict)).toEqual([]);
  });
});

describe("bundles", () => {
  it("keeps the capability snapshot out of client components", () => {
    const leaking = components
      .filter((file) => /^\s*["']use client["']/.test(file.text) && /capabilityData|snapshots\/artificial-analysis/.test(file.text))
      .map((file) => file.path);
    expect(leaking).toEqual([]);
  });
});
