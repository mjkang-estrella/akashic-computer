import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { akashic } from "./lint/rules.mjs";

// esquery regex literals cannot contain a slash, hence \u002F.
const LOOPBACK_URL = "^(https?|wss?):\\u002F\\u002F(localhost|127\\.0\\.0\\.1|\\[::1\\])";
const SERIF_CLASS = "\\bfont-display\\b";
const BROWSER_STORAGE = ["localStorage", "sessionStorage", "indexedDB"];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"],
    plugins: { akashic },
    rules: { "akashic/no-empty-catch": "error" },
  },
  {
    // Upstream recipe sources and Hub metadata are parsed, never evaluated.
    files: ["convex/**/*.ts", "src/**/*.{ts,tsx}", "scripts/**/*.{ts,mjs}"],
    rules: { "no-eval": "error", "no-new-func": "error", "no-implied-eval": "error" },
  },
  {
    files: ["convex/**/*.ts"],
    ignores: ["convex/_generated/**", "convex/catalogSnapshot.ts", "**/*.test.ts"],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      "akashic/catalog-writes-through-helpers": [
        "error",
        { tables: ["catalogEntries", "catalogSummaries", "catalogSummaryCounts"] },
      ],
      "akashic/owner-key-normalized": "error",
    },
  },
  {
    // Convex functions run inside a transaction with time and write limits.
    files: ["convex/**/*.ts"],
    ignores: ["convex/_generated/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "ForStatement[test=null]", message: "Give the loop a bound; a Convex function that cannot finish fails the whole transaction." },
        { selector: ":matches(WhileStatement, DoWhileStatement)[test.value=true]", message: "Give the loop a bound; a Convex function that cannot finish fails the whole transaction." },
      ],
    },
  },
  {
    // Access is enforced in Convex functions; pages stay free of authenticated server rendering.
    files: ["src/**/*.{ts,tsx}", "convex/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["@convex-dev/auth/nextjs", "@convex-dev/auth/nextjs/*"], message: "Authenticate in the client and enforce access in Convex functions." }] },
      ],
    },
  },
  {
    files: ["src/app/**/*.{ts,tsx}", "src/components/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      "akashic/dates-in-mono": "error",
      "no-restricted-syntax": [
        "error",
        { selector: `Literal[value=/${LOOPBACK_URL}/]`, message: "The website never connects to a visitor's own machine; the controller connects outward." },
        { selector: `TemplateElement[value.raw=/${LOOPBACK_URL}/]`, message: "The website never connects to a visitor's own machine; the controller connects outward." },
        { selector: `JSXElement[openingElement.name.name='button'] JSXAttribute[name.name='className'] Literal[value=/${SERIF_CLASS}/]`, message: "Serif type names the product and models; it does not appear inside buttons." },
        { selector: `JSXElement[openingElement.name.name='button'] JSXAttribute[name.name='className'] TemplateElement[value.raw=/${SERIF_CLASS}/]`, message: "Serif type names the product and models; it does not appear inside buttons." },
      ],
    },
  },
  {
    // Unsaved comparison choices stay in memory; saving is an explicit account action.
    files: ["src/components/comparison/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-globals": ["error", ...BROWSER_STORAGE],
      "no-restricted-properties": [
        "error",
        ...BROWSER_STORAGE.map((property) => ({ object: "window", property })),
      ],
    },
  },
  {
    // The handoff converter only reads the named files it is given.
    files: ["scripts/convert-qwen-benchmarks.ts"],
    rules: {
      "no-restricted-globals": ["error", "fetch", "XMLHttpRequest", "WebSocket"],
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["node:child_process", "child_process", "node:http", "http", "node:https", "https", "node:net", "net", "node:os", "os"], message: "The converter must not run programs, inspect the machine or contact services." }] },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "output/**",
    "convex/_generated/**",
    "local-computer/dist/**",
    "local-computer/.local/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
