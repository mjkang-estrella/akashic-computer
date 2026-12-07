import http from "node:http";
import {
  readFileSync,
  readdirSync,
  writeFileSync,
  linkSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual, randomBytes } from "node:crypto";
import { stateDir, loadConfig } from "./config.mjs";
import { Store } from "./store.mjs";
import { Fleet } from "./fleet.mjs";
import { Runner } from "./runner.mjs";
import { Service } from "./service.mjs";
import { CloudRelay } from "./cloud.mjs";

const config = loadConfig();
const lock = join(stateDir, "controller.lock");

function removeControllerLock() {
  try {
    unlinkSync(lock);
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Could not remove the controller lock", error);
  }
}

try {
  if (process.platform !== "win32") {
    try {
      let content = readFileSync(lock, "utf8");
      if (!content.trim()) {
        // Without hard links a starting controller creates the lock an instant before
        // writing its PID, and keeps its staging file until it has. A live staging file
        // therefore means the lock is being taken, not that a crash left it empty.
        const starting = readdirSync(stateDir).some((name) => {
          if (!name.startsWith("controller.lock.")) return false;
          const other = Number(name.slice("controller.lock.".length));
          if (!Number.isInteger(other) || other <= 0 || other === process.pid)
            return false;
          try {
            process.kill(other, 0);
            return true;
          } catch (e) {
            return e.code === "EPERM";
          }
        });
        if (starting) throw new Error("Controller is already running");
        content = readFileSync(lock, "utf8");
      }
      const pid = Number(content);
      // A lock left empty by a crash reads as 0, and signalling 0 targets this process's
      // own group, which always succeeds. Only a real PID can prove another controller.
      // Anything that is not a PID a process could have was not written by a controller.
      if (Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff)
        process.kill(pid, 0);
      else throw Object.assign(new Error("Stale lock"), { code: "ESRCH" });
      throw new Error("Controller is already running");
    } catch (e) {
      // Reclaim the lock only when its owner is known to be gone. A lock that could not
      // be inspected may still be held, so any other error stops startup.
      if (e.code === "ESRCH") unlinkSync(lock);
      else if (e.code !== "ENOENT") throw e;
    }
  }
  // Link a fully written file into place, so the lock never exists without its PID and
  // a controller starting at the same moment cannot mistake it for a stale one.
  const pending = `${lock}.${process.pid}`;
  writeFileSync(pending, String(process.pid), { mode: 0o600 });
  try {
    linkSync(pending, lock);
  } catch (e) {
    if (e.code === "EEXIST") throw e;
    // The state directory's filesystem has no hard links; create the lock directly.
    writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  } finally {
    unlinkSync(pending);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
const tokenPath = join(stateDir, "token");
let token;
try {
  token = readFileSync(tokenPath, "utf8").trim();
} catch (e) {
  // Only a missing file means there is no token yet. Replacing one that merely could
  // not be read would lock out every client that holds it.
  if (e.code !== "ENOENT") {
    console.error(`Cannot read the local access token: ${e.message}`);
    removeControllerLock();
    process.exit(1);
  }
  token = "";
}
// An empty token would compare equal to a request that sends no credential at all.
if (!token) {
  token = randomBytes(32).toString("hex");
  // Replace rather than rewrite: the mode only applies to a newly created file.
  rmSync(tokenPath, { force: true });
  writeFileSync(tokenPath, token, { flag: "wx", mode: 0o600 });
}
const store = new Store(stateDir);
const fleet = new Fleet(config);
const runner = new Runner(store, fleet, config);
const service = new Service(store, fleet, runner, config);
const relay = new CloudRelay(store, fleet, runner, config);
relay.start();
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const equal = (candidate) => {
  if (typeof candidate !== "string" || !candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};
const send = (res, status, data) => {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
};
const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  const expectedHost = `127.0.0.1:${config.port}`;
  if (
    req.headers.host !== expectedHost &&
    req.headers.host !== `localhost:${config.port}`
  )
    return send(res, 403, { error: "Invalid host" });
  if (
    req.headers.origin &&
    ![`http://${expectedHost}`, `http://localhost:${config.port}`].includes(
      req.headers.origin,
    )
  )
    return send(res, 403, { error: "Invalid origin" });
  const url = new URL(req.url, `http://${expectedHost}`);
  if (req.method === "GET" && url.pathname === "/healthz")
    return send(res, 200, { status: "ok", version: "0.4.0" });
  if (req.method === "POST" && url.pathname === "/api/login") {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 1000)
        return send(res, 413, { error: "Request too large" });
    }
    try {
      if (!equal(JSON.parse(body).token))
        return send(res, 401, { error: "Incorrect local access token" });
    } catch {
      return send(res, 400, { error: "Invalid request" });
    }
    res.setHeader(
      "Set-Cookie",
      `akashic_session=${token}; HttpOnly; SameSite=Strict; Path=/`,
    );
    return send(res, 200, { ok: true });
  }
  if (url.pathname.startsWith("/api/")) {
    const cookie = req.headers.cookie
      ?.split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith("akashic_session="))
      ?.slice(16);
    if (
      !equal(req.headers.authorization?.replace(/^Bearer /, "")) &&
      !equal(cookie)
    )
      return send(res, 401, { error: "Local sign-in required" });
    if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
    if (!req.headers["content-type"]?.startsWith("application/json"))
      return send(res, 415, { error: "JSON required" });
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 70000)
        return send(res, 413, { error: "Request too large" });
    }
    try {
      const result = await service.call(
        url.pathname.slice(5),
        JSON.parse(body),
      );
      return send(res, 200, result);
    } catch (e) {
      return send(res, 400, {
        error:
          e.name === "ZodError" ? "Invalid operation arguments" : e.message,
      });
    }
  }
  const files = {
    "/": ["dist/index.html", "text/html"],
    "/app.js": ["dist/app.js", "text/javascript"],
    "/style.css": ["dist/style.css", "text/css"],
  };
  if (req.method !== "GET" || !files[url.pathname])
    return send(res, 404, { error: "Not found" });
  const [path, type] = files[url.pathname];
  try {
    res.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    });
    res.end(readFileSync(join(root, path)));
  } catch {
    send(res, 503, { error: "Build the UI with npm run build" });
  }
});
server.requestTimeout = 35000;
server.listen(config.port, "127.0.0.1", () =>
  console.log(`Akashic Computer is running at http://127.0.0.1:${config.port}`),
);
function stop() {
  relay.stop();
  runner.closing = true;
  runner.active?.abort.abort();
  server.close(() => {
    removeControllerLock();
    process.exit(0);
  });
  setTimeout(() => {
    removeControllerLock();
    process.exit(0);
  }, 2000).unref();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("exit", () => {
  try {
    if (readFileSync(lock, "utf8") === String(process.pid)) removeControllerLock();
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Could not read the controller lock on exit", error);
  }
});
