import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.mjs";
import { Fleet } from "../src/fleet.mjs";
import {
  CloudRelay,
  PROGRESS_KEEPALIVE_MS,
  cloudCall,
  deriveCloudUrl,
} from "../src/cloud.mjs";
import { Service } from "../src/service.mjs";

function setup(t, request, extraOptions = {}, config = {}) {
  const dir = mkdtempSync(join(tmpdir(), "akashic-cloud-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const runner = {
    active: null,
    wakes: 0,
    wake() {
      this.wakes++;
    },
    cancel(id) {
      store.job(id).status = "cancelled";
    },
  };
  const fleet = {
    models: async () => ({ status: "online", models: [{ id: "local-model" }] }),
    snapshot: async () => ({ hosts: [] }),
  };
  const relay = new CloudRelay(
    store,
    fleet,
    runner,
    config,
    { request, paired: () => true, subscribeWorkSignal: false, ...extraOptions },
  );
  relay.lastHeartbeat = Date.now();
  return { dir, store, runner, relay };
}
// The fields the account accepts in an inventory report, read from its validator.
function accountFields(validator) {
  const source = readFileSync(
    new URL("../../convex/connector.ts", import.meta.url),
    "utf8",
  );
  const fields = source.match(
    new RegExp(`const ${validator} = v\\.object\\(\\{([^}]*)\\}\\)`),
  )[1];
  return [...fields.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]);
}
const claim = {
  job: {
    _id: "cloud-job",
    prompt: "hello",
    maxTokens: 512,
    leaseId: "lease",
    lastSequence: 0,
  },
  conversation: { _id: "conversation", title: "Cloud", mode: "chat" },
  deployment: { model: "local-model" },
  messages: [{ role: "user", content: "hello" }],
  reconcile: false,
};
test("cloud dispatch persists identity before starting and does not duplicate on reconnect", async (t) => {
  let claims = 0;
  const { store, relay, runner } = setup(t, async (op, args) => {
    if (op === "poll" && args.canClaim) {
      claims++;
      return { connectorId: "connector", claim };
    }
    return { status: "running" };
  });
  await relay.tick();
  assert.equal(runner.wakes, 1);
  assert.equal(store.data.jobs.length, 1);
  assert.equal(store.data.jobs[0].cloudJobId, "cloud-job");
  await relay.tick();
  assert.equal(claims, 1);
  assert.equal(runner.wakes, 1);
  assert.equal(store.data.sessions[0].messages.length, 1);
});
test("ambiguous cloud lease without local receipt is interrupted, never replayed", async (t) => {
  const calls = [];
  const { relay, runner } = setup(t, async (op, args) => {
    calls.push({ op, args });
    return op === "poll"
      ? { connectorId: "connector", claim: { ...claim, reconcile: true } }
      : { status: "interrupted" };
  });
  await relay.tick();
  assert.equal(runner.wakes, 0);
  assert.equal(calls.at(-1).args.status, "interrupted");
});
test("cloud cancellation is propagated to active local job", async (t) => {
  const { store, relay } = setup(t, async (op) =>
    op === "poll"
      ? { connectorId: "connector", claim }
      : { status: "cancelling" },
  );
  await relay.tick();
  assert.equal(store.data.jobs[0].status, "cancelled");
});
test("revoked connector stops its local cloud work but preserves unrelated local jobs", async (t) => {
  const { store, relay } = setup(t, async () => {
    const e = new Error("revoked");
    e.status = 401;
    throw e;
  });
  const local = store.enqueue(
    store.createSession().id,
    "local",
    "local-key",
    512,
  );
  const remote = store.enqueue(
    store.createSession().id,
    "remote",
    "remote-key",
    512,
    { cloudJobId: "cloud", cloudLeaseId: "lease" },
  );
  await relay.tick();
  assert.equal(remote.status, "cancelled");
  assert.equal(local.status, "queued");
  assert.ok(relay.nextAttempt > Date.now());
});
test("a native local job blocks cloud claims until the shared runner is free", async (t) => {
  let called = 0;
  const { relay, runner } = setup(t, async () => {
    called++;
    return { connectorId: "connector", claim };
  });
  runner.active = { id: "native" };
  await relay.tick();
  assert.equal(called, 0);
});

test("unchanged inventories become presence-only heartbeats and failures retry inventory", async (t) => {
  const calls = [];
  let fail = false;
  const { relay, runner } = setup(t, async (op, args) => {
    calls.push({ op, args });
    if (fail) throw new Error("offline");
    return { connectorId: "connector", claim: null };
  });
  runner.active = { id: "local" };
  relay.lastHeartbeat = 0;
  await relay.tick();
  assert.equal(calls[0].op, "poll");
  assert.equal(calls[0].args.includeHeartbeat, true);
  assert.ok(calls[0].args.deployments);
  relay.lastHeartbeat = 0;
  await relay.tick();
  assert.equal(calls[1].args.includeHeartbeat, true);
  assert.equal(calls[1].args.deployments, undefined);
  assert.equal(calls[1].args.devices, undefined);
  relay.fleet.models = async () => ({ status: "online", models: [{ id: "changed" }] });
  relay.lastHeartbeat = 0;
  fail = true;
  await relay.tick();
  fail = false;
  relay.nextAttempt = 0;
  await relay.tick();
  assert.equal(calls.at(-1).args.deployments[0].model, "changed");
});

test("WebSocket work signal skips idle claim polling and wakes immediately on queued work", async (t) => {
  const calls = [];
  let triggerSignal = null;
  let triggerConnected = null;
  let closed = false;
  const { relay, runner } = setup(
    t,
    async (op, args) => {
      calls.push({ op, args });
      return {
        connectorId: "connector",
        claim: calls.length === 1 ? claim : null,
      };
    },
    {
      paired: () => ({
        site: "https://example.convex.site",
        token: "a".repeat(64),
        connectorId: "connector",
      }),
      subscribeWorkSignal: ({ cloudUrl, signalHash, onSignal, onConnectedChange }) => {
        assert.equal(cloudUrl, "https://example.convex.cloud");
        assert.match(signalHash, /^[a-f0-9]{64}$/);
        triggerSignal = onSignal;
        triggerConnected = onConnectedChange;
        return () => {
          closed = true;
        };
      },
    },
  );
  relay.ensureSignalSubscription();
  relay.signalConnected = true;
  // Idle ticks between heartbeats make zero HTTP calls when the WebSocket signal is connected.
  await relay.tick();
  await relay.tick();
  assert.equal(calls.length, 0);

  // Incoming work signal wakes the relay immediately, claims in one poll, and reports progress.
  triggerSignal("cloud-job||");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].op, "poll");
  assert.equal(calls[0].args.canClaim, true);
  assert.equal(calls[1].op, "progress");
  assert.equal(runner.wakes, 1);

  relay.stop();
  assert.equal(closed, true);
  assert.equal(typeof triggerConnected, "function");
});

test("in-flight work signal during poll is preserved and 401 suppresses WebSocket reconnect loop", async (t) => {
  let subscribeCount = 0;
  let triggerSignal = null;
  let resolveFirstPoll = null;
  let pollCount = 0;
  const { relay } = setup(
    t,
    async (op) => {
      if (op === "poll") {
        pollCount++;
        if (pollCount === 1) {
          return await new Promise((resolve) => {
            resolveFirstPoll = () => resolve({ connectorId: "connector", claim: null });
          });
        }
        const e = new Error("revoked");
        e.status = 401;
        throw e;
      }
      return { status: "running" };
    },
    {
      paired: () => ({
        site: "https://example.convex.site",
        token: "c".repeat(64),
        connectorId: "connector",
      }),
      subscribeWorkSignal: ({ onSignal }) => {
        subscribeCount++;
        triggerSignal = onSignal;
        return () => {};
      },
    },
  );
  relay.ensureSignalSubscription();
  relay.signalConnected = true;
  relay.workSignaled = true;
  const firstTick = relay.tick();
  await new Promise((r) => setTimeout(r, 5));
  // Signal arrives while poll #1 is still in flight; it must trigger poll #2 after #1 resolves.
  triggerSignal("job-2||");
  resolveFirstPoll();
  await firstTick;
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(pollCount, 2);
  assert.equal(subscribeCount, 1);
  // After HTTP 401 on poll #2, subsequent ticks must not reopen the WebSocket for the same revoked credential.
  relay.nextAttempt = 0;
  await relay.tick();
  assert.equal(subscribeCount, 1);
});

test("heartbeat and claim combine into one poll call when both are due", async (t) => {
  const calls = [];
  const { relay } = setup(t, async (op, args) => {
    calls.push({ op, args });
    return { connectorId: "connector", claim: null };
  });
  relay.lastHeartbeat = 0;
  relay.lastClaim = 0;
  await relay.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, "poll");
  assert.equal(calls[0].args.includeHeartbeat, true);
  assert.equal(calls[0].args.canClaim, true);
});

test("deriveCloudUrl maps .convex.site to .convex.cloud and honors explicit cloudUrl", () => {
  assert.equal(
    deriveCloudUrl({ site: "https://artful-nightingale-491.convex.site" }),
    "https://artful-nightingale-491.convex.cloud",
  );
  assert.equal(
    deriveCloudUrl(
      { site: "https://custom.example.com" },
      { cloudUrl: "https://explicit.convex.cloud" },
    ),
    "https://explicit.convex.cloud",
  );
  assert.equal(deriveCloudUrl({ site: "https://custom.example.com" }), null);
});

test("account_bundle forwards a single bundled client-read operation", async (t) => {
  const calls = [];
  const dir = mkdtempSync(join(tmpdir(), "akashic-bundle-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = new Service(new Store(dir), {}, {}, {}, {
    paired: () => ({ site: "https://example.convex.site" }),
    request: async (op, args) => {
      calls.push({ op, args });
      return { overview: { connectors: [], devices: [], deployments: [] }, sessions: [], session: null };
    },
  });
  await service.call("account_bundle", { id: "conv-1" });
  assert.deepEqual(calls, [
    { op: "client-read", args: { operation: "bundle", conversationId: "conv-1" } },
  ]);
});

test("progress batches changed text, omits unchanged output on keepalive, and flushes completion", async (t) => {
  const calls = [];
  const { relay, store } = setup(t, async (op, args) => {
    calls.push({ op, args });
    return { status: args.status };
  });
  const job = store.enqueue(store.createSession().id, "hi", "batch-test", 512,
    { cloudJobId: "job", cloudLeaseId: "lease" });
  job.status = "running";
  job.output = "first";
  await relay.report(job);
  job.output = "first second";
  await relay.report(job);
  assert.equal(calls.length, 1);
  relay.reported.get(job.id).at -= 2000;
  await relay.report(job);
  assert.equal(calls[1].args.content, "first second");
  relay.reported.get(job.id).at -= PROGRESS_KEEPALIVE_MS;
  await relay.report(job);
  assert.equal(calls[2].args.content, undefined);
  assert.equal(calls[2].args.events, undefined);
  job.status = "succeeded";
  await relay.report(job);
  assert.equal(calls[3].args.content, "first second");
  assert.equal(calls[3].args.status, "completed");
  assert.equal(job.cloudCompleted, true);
});

test("a failed progress report does not acknowledge output", async (t) => {
  let fail = true;
  const calls = [];
  const { relay, store } = setup(t, async (op, args) => {
    calls.push({ op, args });
    if (fail) throw new Error("offline");
    return { status: args.status };
  });
  const job = store.enqueue(store.createSession().id, "hi", "retry-test", 512,
    { cloudJobId: "job", cloudLeaseId: "lease" });
  job.status = "running";
  job.output = "full output";
  await assert.rejects(relay.report(job), /offline/);
  fail = false;
  await relay.report(job);
  assert.equal(calls[1].args.content, "full output");
  assert.ok(calls[1].args.sequence > calls[0].args.sequence);
});

test("a host without a state still reports a status the cloud accepts", async (t) => {
  const calls = [];
  const { relay, runner } = setup(t, async (op, args) => {
    calls.push({ op, args });
    return { connectorId: "connector", claim: null };
  });
  runner.active = { id: "local" };
  relay.fleet.snapshot = async () => ({
    hosts: [{ id: "spare", observedAt: null }],
  });
  relay.lastHeartbeat = 0;
  await relay.tick();
  assert.equal(calls[0].args.devices[0].status, "unknown");
});

test("an oversized output is trimmed, and never reported as a complete answer", async (t) => {
  const calls = [];
  const { relay, store } = setup(t, async (op, args) => {
    calls.push({ op, args });
    return { status: args.status };
  });
  const job = store.enqueue(store.createSession().id, "hi", "oversized", 512,
    { cloudJobId: "job", cloudLeaseId: "lease" });
  job.status = "succeeded";
  job.output = "x".repeat(300001);
  await relay.report(job);
  assert.equal(calls[0].args.content.length, 300000);
  assert.equal(calls[0].args.status, "failed");
  assert.match(calls[0].args.error, /exceeded the size/);
  assert.equal(job.output.length, 300001);
  assert.equal(job.cloudCompleted, true);
});

test("a pause is logged once, and again when the same error returns after a recovery", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  let fail = true;
  const { relay } = setup(t, async () => {
    if (fail) throw new Error("offline");
    return { connectorId: "connector", claim: null };
  });
  const attempt = async () => {
    relay.lastHeartbeat = 0;
    relay.lastClaim = 0;
    relay.nextAttempt = 0;
    await relay.tick();
  };
  await attempt();
  await attempt();
  assert.equal(log.mock.callCount(), 1);
  fail = false;
  await attempt();
  fail = true;
  await attempt();
  assert.equal(log.mock.callCount(), 2);
  assert.match(log.mock.calls[1].arguments[0], /offline/);
});

test("a non-JSON error response keeps its HTTP status", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    new Response("<html>Unauthorized</html>", { status: 401 }),
  );
  await assert.rejects(
    cloudCall("heartbeat", {}, { site: "https://example.invalid", token: "t" }),
    (e) => e.status === 401 && /401/.test(e.message),
  );
});

test("device-only conversations are never sent to the account", async (t) => {
  const secret = "DEVICE-ONLY-TEXT";
  const calls = [];
  const { store, relay } = setup(t, async (op, args) => {
    calls.push({ op, args });
    return op === "poll"
      ? { connectorId: "connector", claim }
      : { status: args.status };
  });
  const session = store.createSession(`${secret} title`);
  const job = store.enqueue(session.id, `${secret} prompt`, "device-only", 512);
  job.status = "succeeded";
  job.output = `${secret} answer`;
  job.events.push({ tool: `${secret} tool`, status: "done" });
  session.messages.push({ role: "assistant", content: job.output, jobId: job.id });
  relay.lastHeartbeat = 0;
  await relay.tick();
  assert.ok(!JSON.stringify(calls).includes(secret));
  // The pass covered every kind of request: a heartbeat, a claim, and a progress report.
  assert.deepEqual(calls.map((call) => call.op), ["poll", "progress"]);
  assert.equal(calls[0].args.includeHeartbeat, true);
  assert.equal(calls[0].args.canClaim, true);
});

test("an unpaired controller contacts no account and still serves device-only conversations", async (t) => {
  let requests = 0;
  const forbidden = async () => {
    requests++;
    throw new Error("must not contact the account");
  };
  const unpaired = { paired: () => null };
  const { store, relay, runner } = setup(t, forbidden, unpaired);
  relay.lastHeartbeat = 0;
  await relay.tick();
  assert.equal(requests, 0);
  const api = new Service(store, relay.fleet, runner, {}, { ...unpaired, request: forbidden });
  assert.equal((await api.call("get_connection", {})).connected, false);
  const session = await api.call("create_session", {});
  const sent = await api.call("send_message", {
    session_id: session.id,
    text: "hello",
    idempotency_key: "unpaired-key",
  });
  assert.equal(sent.status, "queued");
  assert.equal(runner.wakes, 1);
  assert.equal(requests, 0);
});

test("endpoint credentials and SSH details never reach the account, and the connector token travels only as its bearer credential", async (t) => {
  const apiKey = "ENDPOINT-KEY-SENTINEL";
  const pairing = {
    site: "https://example.convex.site",
    token: "f".repeat(64),
    connectorId: "connector",
  };
  const config = {
    endpoint: "http://127.0.0.1:1/v1",
    apiKeyEnv: "AKASHIC_TEST_KEY",
    artifactRepo: "Qwen/model",
    controllerName: "Controller",
    controllerDeviceId: "controller",
  };
  process.env.AKASHIC_TEST_KEY = apiKey;
  t.after(() => delete process.env.AKASHIC_TEST_KEY);
  const sent = [];
  const headers = [];
  let endpointAuthorization;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).startsWith(config.endpoint)) {
      endpointAuthorization = init.headers.Authorization;
      return Response.json({ data: [{ id: "local-model" }] });
    }
    const body = JSON.parse(init.body);
    headers.push(init.headers);
    sent.push({ url: String(url), body });
    return Response.json(
      body.status
        ? { status: body.status }
        : { connectorId: "connector", claim },
    );
  });
  const { dir, relay } = setup(
    t,
    (op, body) => cloudCall(op, body, pairing),
    { paired: () => pairing },
    config,
  );
  mkdirSync(join(dir, "inventory"));
  writeFileSync(
    join(dir, "inventory/hosts.json"),
    JSON.stringify({
      hosts: [{ id: "spark", state: "planned", ssh_alias: "spark-ssh-alias" }],
    }),
  );
  relay.fleet = new Fleet(
    {
      ...config,
      fleetRoot: dir,
      hostOverrides: { spark: { lanAddress: "10.11.12.13" } },
    },
    { platform: "linux", execute: async () => ({ stdout: "{}" }) },
  );
  relay.lastHeartbeat = 0;
  await relay.tick();
  assert.equal(endpointAuthorization, `Bearer ${apiKey}`);
  assert.deepEqual(
    sent.map((call) => call.url),
    [`${pairing.site}/connector/poll`, `${pairing.site}/connector/progress`],
  );
  const unexpected = (value, allowed) =>
    Object.keys(value).filter((key) => !allowed.includes(key));
  const poll = sent[0].body;
  assert.deepEqual(
    unexpected(poll, [
      "includeHeartbeat",
      "devices",
      "deployments",
      "name",
      "canClaim",
      "leaseId",
    ]),
    [],
  );
  assert.deepEqual(poll.devices.map((d) => d.localId), ["spark", "controller"]);
  for (const device of poll.devices)
    assert.deepEqual(unexpected(device, accountFields("deviceValue")), []);
  for (const deployment of poll.deployments)
    assert.deepEqual(unexpected(deployment, accountFields("deploymentValue")), []);
  for (const secret of [apiKey, pairing.token, "spark-ssh-alias", "10.11.12.13"])
    assert.ok(!JSON.stringify(sent).includes(secret), secret);
  for (const header of headers)
    assert.deepEqual(header, {
      "Content-Type": "application/json",
      Authorization: `Bearer ${pairing.token}`,
    });
});

test("repeated failures back off to at most thirty seconds between attempts", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: 1_700_000_000_000 });
  const { relay } = setup(t, async () => {
    throw new Error("offline");
  });
  const delays = [];
  for (let attempt = 0; attempt < 7; attempt++) {
    relay.lastHeartbeat = 0;
    relay.nextAttempt = 0;
    await relay.tick();
    delays.push(relay.nextAttempt - Date.now());
  }
  assert.deepEqual(delays, [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});
