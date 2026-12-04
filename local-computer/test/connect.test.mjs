import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import http from "node:http";

const root = fileURLToPath(new URL("..", import.meta.url));

// Runs asynchronously so the stub account server in this process can answer.
async function node(dir, ...args) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, AKASHIC_STATE_DIR: dir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = { stdout: "", stderr: "" };
  for (const stream of ["stdout", "stderr"])
    child[stream].on("data", (chunk) => (output[stream] += chunk));
  const [code] = await once(child, "close");
  return { code, ...output };
}
const pair = (dir, site) =>
  node(dir, "src/connect.mjs", "--site", site, "--code", "pairing-code");

async function account(t) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, body });
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify(
        req.url === "/connector/enroll"
          ? { enrollmentId: "enrollment" }
          : { status: "approved", connectorId: "connector" },
      ),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = mkdtempSync(join(tmpdir(), "akashic-connect-"));
  t.after(() => {
    server.close();
    rmSync(base, { recursive: true, force: true });
  });
  const { port } = server.address();
  return { requests, port, dir: join(base, "state") };
}

test("pairing stores an owner-only credential, enrolls only its hash, and refuses to pair twice", async (t) => {
  const { requests, port, dir } = await account(t);
  const site = `http://127.0.0.1:${port}`;
  const file = join(dir, "cloud.json");
  assert.equal((await pair(dir, site)).code, 0);
  if (process.platform !== "win32") {
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(file).mode & 0o777, 0o600);
  }
  const saved = readFileSync(file, "utf8");
  const { token, ...pairing } = JSON.parse(saved);
  assert.deepEqual(pairing, { site, connectorId: "connector" });
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    requests.map((request) => request.path),
    ["/connector/enroll", "/connector/enrollment-status"],
  );
  assert.equal(
    JSON.parse(requests[0].body).credentialHash,
    createHash("sha256").update(token).digest("hex"),
  );
  for (const request of requests) assert.ok(!request.body.includes(token));

  const again = await pair(dir, site);
  assert.notEqual(again.code, 0);
  assert.match(again.stderr, /already paired/);
  assert.equal(readFileSync(file, "utf8"), saved);
  assert.equal(requests.length, 2);

  // The relay reads its pairing from this file alone, so removing it unpairs the controller.
  const paired = () =>
    node(
      dir,
      "--input-type=module",
      "-e",
      "import { cloudConfig } from './src/cloud.mjs'; console.log(JSON.stringify(cloudConfig()));",
    ).then((result) => JSON.parse(result.stdout));
  assert.deepEqual(await paired(), JSON.parse(saved));
  rmSync(file);
  assert.equal(await paired(), null);
});

test("pairing refuses plain HTTP to any address but this computer's loopback", async (t) => {
  const { requests, port, dir } = await account(t);
  const lan =
    Object.values(networkInterfaces())
      .flat()
      .find((i) => i.family === "IPv4" && !i.internal)?.address ?? "192.0.2.1";
  const result = await pair(dir, `http://${lan}:${port}`);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /trusted HTTPS/);
  assert.deepEqual(requests, []);
});
