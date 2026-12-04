import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  readFileSync,
  statSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir, networkInterfaces } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import http from "node:http";
async function startController(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "akashic-http-"));
  mkdirSync(join(dir, "inventory"));
  writeFileSync(join(dir, "inventory/hosts.json"), '{"hosts":[]}');
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((r) => socket.close(r));
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({ endpoint: "http://127.0.0.1:1/v1", fleetRoot: dir, port }),
  );
  // A null content creates a directory, which stands in for a file that cannot be read.
  for (const [name, content] of Object.entries(files))
    if (content === null) mkdirSync(join(dir, name));
    else writeFileSync(join(dir, name), content);
  const child = spawn(process.execPath, ["src/server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, AKASHIC_STATE_DIR: dir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    child.kill("SIGTERM");
    if (child.exitCode === null) await once(child, "exit");
    rmSync(dir, { recursive: true, force: true });
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  await Promise.race([
    once(child.stdout, "data"),
    once(child, "close").then(() => {
      throw Object.assign(new Error(`Server exited: ${stderr.trim()}`), { dir });
    }),
    new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Startup timed out")),
        5000,
      );
      timer.unref();
    }),
  ]);
  return { dir, url: `http://127.0.0.1:${port}` };
}
test("HTTP boundary requires authentication, validates origin and host, and keeps token out of HTML", async (t) => {
  const { url } = await startController(t, {
    token: "test-only-token-not-a-secret",
  });
  const post = (headers = {}, body = "{}") =>
    fetch(url + "/api/list_sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
    });
  assert.equal((await post()).status, 401);
  assert.equal(
    (
      await post({
        Authorization: "Bearer test-only-token-not-a-secret",
        Origin: "https://attacker.example",
      })
    ).status,
    403,
  );
  const invalidHostStatus = await new Promise((resolve, reject) => {
    const req = http.request(
      url + "/api/list_sessions",
      {
        method: "POST",
        headers: {
          Host: "attacker.example",
          Authorization: "Bearer test-only-token-not-a-secret",
          "Content-Type": "application/json",
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", reject);
    req.end("{}");
  });
  assert.equal(invalidHostStatus, 403);
  assert.equal(
    (await post({ Authorization: "Bearer test-only-token-not-a-secret" }))
      .status,
    200,
  );
  const login = await fetch(url + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "test-only-token-not-a-secret" }),
  });
  assert.equal(login.status, 200);
  assert.match(login.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
  assert.equal(
    (await post({ Cookie: login.headers.get("set-cookie").split(";")[0] }))
      .status,
    200,
  );
  const html = await (await fetch(url)).text();
  assert.ok(!html.includes("test-only-token-not-a-secret"));
});
test("the controller accepts connections on loopback only", async (t) => {
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((i) => i.family === "IPv4" && !i.internal)?.address;
  if (!lan) return t.skip("this host has no non-loopback IPv4 address");
  const { url } = await startController(t, { token: "test-only-token" });
  const connect = (host) =>
    new Promise((resolve) => {
      const socket = net.connect(Number(new URL(url).port), host);
      socket.setTimeout(3000, () => socket.destroy(new Error("timed out")));
      socket.once("error", (e) => resolve(e.code ?? e.message));
      socket.once("connect", () => {
        socket.destroy();
        resolve("connected");
      });
    });
  assert.equal(await connect("127.0.0.1"), "connected");
  assert.equal(await connect(lan), "ECONNREFUSED");
});
test("an empty token file or lock left by a crash cannot disable authentication or block startup", async (t) => {
  const { dir, url } = await startController(t, {
    token: "\n",
    "controller.lock": "",
  });
  const post = (headers = {}) =>
    fetch(url + "/api/list_sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: "{}",
    });
  assert.equal((await post()).status, 401);
  assert.equal((await post({ Authorization: "Bearer " })).status, 401);
  assert.equal((await post({ Cookie: "akashic_session=" })).status, 401);
  const login = await fetch(url + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "" }),
  });
  assert.equal(login.status, 401);
  const token = readFileSync(join(dir, "token"), "utf8");
  assert.match(token, /^[0-9a-f]{64}$/);
  if (process.platform !== "win32")
    assert.equal(statSync(join(dir, "token")).mode & 0o777, 0o600);
  assert.equal((await post({ Authorization: `Bearer ${token}` })).status, 200);
});
test("an empty lock is not reclaimed while the controller that created it is still starting", async (t) => {
  await assert.rejects(
    startController(t, {
      "controller.lock": "",
      [`controller.lock.${process.pid}`]: String(process.pid),
    }),
    (e) => {
      assert.match(e.message, /Server exited: Controller is already running/);
      assert.equal(readFileSync(join(e.dir, "controller.lock"), "utf8"), "");
      return true;
    },
  );
});
test("a token that cannot be read stops startup and releases the lock", async (t) => {
  await assert.rejects(startController(t, { token: null }), (e) => {
    assert.match(e.message, /Server exited: Cannot read the local access token/);
    assert.ok(existsSync(join(e.dir, "token")));
    assert.ok(!existsSync(join(e.dir, "controller.lock")));
    return true;
  });
});
test("a lock that cannot be inspected stops startup and is left in place", async (t) => {
  await assert.rejects(
    startController(t, { "controller.lock": null }),
    (e) => {
      assert.match(e.message, /Server exited: EISDIR/);
      assert.ok(existsSync(join(e.dir, "controller.lock")));
      return true;
    },
  );
});
