import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Store } from "../src/store.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const mode = (path) => statSync(path).mode & 0o777;

test("setup creates owner-only state and refuses to replace an existing installation", (t) => {
  const base = mkdtempSync(join(tmpdir(), "akashic-setup-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, "state");
  const setup = () =>
    spawnSync(
      process.execPath,
      ["src/setup.mjs", "--fleet", base, "--endpoint", "http://127.0.0.1:1/v1"],
      { cwd: root, env: { ...process.env, AKASHIC_STATE_DIR: dir }, encoding: "utf8" },
    );
  assert.equal(setup().status, 0);
  new Store(dir);
  const files = ["config.json", "token", "state.json"];
  if (process.platform !== "win32") {
    assert.equal(mode(dir), 0o700);
    for (const file of files) assert.equal(mode(join(dir, file)), 0o600, file);
  }
  const contents = () => files.map((file) => readFileSync(join(dir, file), "utf8"));
  const before = contents();
  assert.match(before[1], /^[0-9a-f]{64}$/);
  const again = setup();
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /already exists/);
  assert.deepEqual(contents(), before);
});

test("a controller started without setup still creates an owner-only state directory", { skip: process.platform === "win32" }, (t) => {
  const base = mkdtempSync(join(tmpdir(), "akashic-store-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  new Store(join(base, "state"));
  assert.equal(mode(join(base, "state")), 0o700);
  assert.equal(mode(join(base, "state/state.json")), 0o600);
});
