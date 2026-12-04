import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const modelFacing = [
  "open_workspace",
  "delegate_task",
  "get_task_status",
  "get_task_result",
];

async function connect(t) {
  const dir = mkdtempSync(join(tmpdir(), "akashic-mcp-"));
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({ endpoint: "http://127.0.0.1:1/v1", fleetRoot: dir, port: 1 }),
  );
  writeFileSync(join(dir, "token"), "test-only-token");
  const client = new Client({ name: "test", version: "0.0.0" });
  t.after(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["src/mcp.mjs"],
      cwd: root,
      env: { ...process.env, AKASHIC_STATE_DIR: dir },
    }),
  );
  return client;
}

test("the host model is offered exactly the four documented tools and the skill names no others", async (t) => {
  const client = await connect(t);
  const { tools } = await client.listTools();
  const panelOnly = (tool) =>
    JSON.stringify(tool._meta?.ui?.visibility) === '["app"]';
  assert.deepEqual(
    tools.filter((tool) => !panelOnly(tool)).map((tool) => tool.name).sort(),
    [...modelFacing].sort(),
  );
  const hidden = tools.filter(panelOnly);
  assert.ok(hidden.length > 0);
  for (const tool of hidden)
    assert.equal(tool._meta["openai/visibility"], "private", tool.name);
  assert.deepEqual(
    Object.keys(
      tools.find((tool) => tool.name === "delegate_task").inputSchema.properties,
    ),
    ["brief", "idempotency_key", "max_tokens"],
  );
  const named = readFileSync(join(root, "skills/local-fleet/SKILL.md"), "utf8")
    .match(/\b[a-z]+(?:_[a-z]+)+\b/g);
  assert.ok(named.length > 0);
  for (const name of named) assert.ok(modelFacing.includes(name), name);
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.deepEqual(client.getServerVersion(), { name: "akashic-local", version });
});
