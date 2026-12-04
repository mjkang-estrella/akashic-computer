import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const json = (path) => JSON.parse(read(path));

test("the plugin keeps the identity that installed clients and stored conversations use", () => {
  const plugin = json("plugin.json");
  const codex = json(".codex-plugin/plugin.json");
  for (const manifest of [json("package.json"), plugin, codex])
    assert.equal(manifest.name, "akashic-local");
  for (const path of ["mcp.json", ".mcp.json"])
    assert.deepEqual(Object.keys(json(path).mcpServers), ["akashic-local"], path);
  assert.equal(
    plugin.extensions["com.openai"].interface.displayName,
    "Akashic Computer",
  );
  assert.equal(codex.interface.displayName, "Akashic Computer");
  assert.match(read("src/mcp.mjs"), /new McpServer\(\s*\{ name: "akashic-local",/);
  assert.match(read("src/package.mjs"), /"plugins\/akashic-local"/);
});

test("manifests, the MCP server, the controller, and the panel report one version", () => {
  const { version } = json("package.json");
  assert.match(version, /^\d+\.\d+\.\d+$/);
  for (const path of ["package-lock.json", "plugin.json", ".codex-plugin/plugin.json"])
    assert.equal(json(path).version, version, path);
  for (const path of ["src/mcp.mjs", "src/server.mjs", "web/app.tsx"])
    assert.deepEqual(
      read(path).match(/\bversion: "[^"]*"/g),
      [`version: "${version}"`],
      path,
    );
});
