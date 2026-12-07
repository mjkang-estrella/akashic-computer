import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { ConvexClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { stateDir } from "./config.mjs";
import { MAX_OUTPUT_CHARS } from "./runner.mjs";

export const HEARTBEAT_INTERVAL_MS = 150_000;
export const FALLBACK_CLAIM_INTERVAL_MS = 15_000;
export const PROGRESS_BATCH_MS = 2_000;
export const PROGRESS_KEEPALIVE_MS = 15_000;

const WORK_SIGNAL_REF = makeFunctionReference("connector:workSignal");

export function cloudConfig() {
  try {
    return JSON.parse(readFileSync(join(stateDir, "cloud.json"), "utf8"));
  } catch {
    return null;
  }
}

export function deriveCloudUrl(pairing, config = {}) {
  if (typeof config?.cloudUrl === "string" && config.cloudUrl) return config.cloudUrl;
  if (typeof pairing?.cloudUrl === "string" && pairing.cloudUrl) return pairing.cloudUrl;
  if (typeof pairing?.site === "string" && pairing.site.endsWith(".convex.site")) {
    return pairing.site.replace(/\.convex\.site$/, ".convex.cloud");
  }
  return null;
}

export function workSignalHash(token) {
  return createHash("sha256").update(`work-signal:${token}`).digest("hex");
}

function defaultSubscribeWorkSignal({ cloudUrl, signalHash, onSignal, onConnectedChange }) {
  if (!cloudUrl || !signalHash || typeof globalThis.WebSocket !== "function") return null;
  const client = new ConvexClient(cloudUrl, {
    webSocketConstructor: globalThis.WebSocket,
    unsavedChangesWarning: false,
  });
  let wsConnected = false;
  let queryErrored = false;
  let lastReported = false;
  const reportConnected = () => {
    const effective = wsConnected && !queryErrored;
    if (effective !== lastReported) {
      lastReported = effective;
      onConnectedChange(effective);
    }
  };
  const unsubscribeConnection =
    typeof client.subscribeToConnectionState === "function"
      ? client.subscribeToConnectionState((state) => {
          wsConnected = Boolean(state?.isWebSocketConnected);
          reportConnected();
        })
      : null;
  const unsubscribe = client.onUpdate(
    WORK_SIGNAL_REF,
    { signalHash },
    (signal) => {
      wsConnected = true;
      queryErrored = false;
      reportConnected();
      if (signal) onSignal(signal);
    },
    () => {
      queryErrored = true;
      reportConnected();
    },
  );
  return () => {
    try {
      unsubscribe?.();
    } catch (error) {
      console.warn("Could not unsubscribe from work signal updates", error);
    }
    try {
      unsubscribeConnection?.();
    } catch (error) {
      console.warn("Could not unsubscribe from connection state updates", error);
    }
    void client.close().catch((error) => {
      console.warn("Could not close the work signal client", error);
    });
  };
}

export async function cloudCall(
  operation,
  body,
  configuration = cloudConfig(),
) {
  if (!configuration)
    throw new Error("Connect this controller to your account first.");
  const r = await fetch(`${configuration.site}/connector/${operation}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${configuration.token}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
    redirect: "error",
  });
  // A proxy or outage can answer with HTML or plain text. The status must survive that,
  // because a 401 is what tells the relay its credential was revoked.
  let data;
  try {
    data = await r.json();
  } catch {
    data = undefined;
  }
  if (!r.ok || data === undefined) {
    const e = new Error(data?.error || `Cloud request failed (${r.status})`);
    e.status = r.status;
    throw e;
  }
  return data;
}
export class CloudRelay {
  constructor(store, fleet, runner, config, options = {}) {
    const request = options.request || cloudCall;
    this.contacted = false;
    this.request = async (operation, body) => {
      const result = await request(operation, body);
      this.contacted = true;
      return result;
    };
    this.paired = options.paired || cloudConfig;
    this.subscribeWorkSignal =
      options.subscribeWorkSignal === false
        ? null
        : options.subscribeWorkSignal || defaultSubscribeWorkSignal;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
    this.fallbackClaimIntervalMs =
      options.fallbackClaimIntervalMs ?? FALLBACK_CLAIM_INTERVAL_MS;
    this.failures = 0;
    this.nextAttempt = 0;
    this.store = store;
    this.fleet = fleet;
    this.runner = runner;
    this.config = config;
    this.stopped = false;
    this.lastHeartbeat = 0;
    this.lastClaim = 0;
    this.lastError = null;
    this.busy = false;
    this.inventorySignature = null;
    this.reported = new Map();
    this.signalConnected = false;
    this.signalKey = null;
    this.revokedSignalKey = null;
    this.signalClose = null;
    this.workSignaled = false;
    this.cancelSignaled = false;
    this.pendingWake = false;
  }
  start() {
    this.ensureSignalSubscription();
    this.timer = setInterval(() => void this.tick(), 1000);
    void this.tick();
  }
  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.closeSignalSubscription();
  }
  closeSignalSubscription() {
    if (this.signalClose) {
      try {
        this.signalClose();
      } catch (error) {
        console.warn("Could not close the relay's work signal subscription", error);
      }
      this.signalClose = null;
    }
    this.signalKey = null;
    this.signalConnected = false;
  }
  ensureSignalSubscription() {
    if (
      this.stopped ||
      this.config.relayEnabled === false ||
      !this.subscribeWorkSignal
    ) {
      this.closeSignalSubscription();
      return;
    }
    const pairing = this.paired();
    if (!pairing || typeof pairing !== "object" || typeof pairing.token !== "string") {
      this.closeSignalSubscription();
      return;
    }
    const cloudUrl = deriveCloudUrl(pairing, this.config);
    if (!cloudUrl) {
      this.closeSignalSubscription();
      return;
    }
    const signalHash = workSignalHash(pairing.token);
    const key = `${cloudUrl}:${signalHash}`;
    // Do not reopen a WebSocket loop for a credential that just received HTTP 401.
    if (this.revokedSignalKey === key) return;
    if (this.signalKey === key && this.signalClose) return;
    this.closeSignalSubscription();
    this.signalKey = key;
    this.signalClose = this.subscribeWorkSignal({
      cloudUrl,
      signalHash,
      onSignal: (signal) => {
        if (typeof signal === "string") {
          const [, , cancelling] = signal.split("|");
          if (cancelling) this.cancelSignaled = true;
        }
        this.workSignaled = true;
        if (this.busy) this.pendingWake = true;
        else if (!this.stopped) void this.tick();
      },
      onConnectedChange: (connected) => {
        this.signalConnected = connected;
        if (connected && !this.stopped) {
          this.workSignaled = true;
          void this.tick();
        }
      },
    });
  }
  async tick() {
    if (
      this.busy ||
      this.stopped ||
      this.config.relayEnabled === false ||
      !this.paired() ||
      Date.now() < this.nextAttempt
    )
      return;
    this.ensureSignalSubscription();
    this.busy = true;
    this.contacted = false;
    let failed = false;
    let attemptedClaim = false;
    try {
      const pairing = this.paired();
      const samePairing = (j) =>
        j.cloudConnectorId === pairing.connectorId &&
        j.cloudSite === pairing.site;
      const unsynced = this.store.data.jobs.find(
        (j) => j.cloudJobId && !j.cloudCompleted && samePairing(j),
      );
      const runnerBusy =
        Boolean(this.runner.active) ||
        this.store.data.jobs.some((j) => j.status === "queued");
      const canClaim = !unsynced && !runnerBusy;

      const now = Date.now();
      const heartbeatDue = now - this.lastHeartbeat > this.heartbeatIntervalMs;
      // When the reactive WebSocket signal is live, skip idle periodic claim polling and
      // wake immediately when work arrives (or piggyback on the 150s heartbeat poll).
      const claimDue =
        canClaim &&
        (this.workSignaled ||
          heartbeatDue ||
          (!this.signalConnected &&
            now - this.lastClaim >= this.fallbackClaimIntervalMs));

      let claim = null;
      if (heartbeatDue || claimDue) {
        const pollBody = {};
        let nextInventorySignature = this.inventorySignature;
        if (heartbeatDue) {
          const snapshot = await this.fleet.snapshot();
          const models = await this.fleet.models();
          const devices = snapshot.hosts.map((h) => ({
            localId: h.id,
            name: h.id === "local-mac" ? "This Mac" : h.id,
            role: h.role || "controller",
            state: h.state || "observed",
            // Inventory entries without a state have no status either, and the cloud
            // rejects a heartbeat whose device is missing one.
            status: h.status || h.state || "unknown",
            ...(h.observedAt ? { observedAt: Date.parse(h.observedAt) } : {}),
            ...(h.hardware ? { hardware: h.hardware } : {}),
            ...(h.memory?.MemTotal
              ? {
                  memoryTotal: h.memory.MemTotal,
                  memoryAvailable: h.memory.MemAvailable,
                }
              : {}),
            ...(h.allocation_group ? { group: h.allocation_group } : {}),
            ...(h.error
              ? { note: h.error }
              : h.failedUnits && h.failedUnits !== "unavailable"
                ? { note: h.failedUnits.slice(0, 1000) }
                : {}),
          }));
          const deployments = models.models.map((m) => ({
            localId: m.id,
            model: m.id,
            status: models.status,
            ...(this.config.artifactRepo
              ? { artifactRepo: this.config.artifactRepo }
              : {}),
          }));
          nextInventorySignature = JSON.stringify({
            pairing,
            devices: devices
              .map((device) => ({ ...device, observedAt: undefined }))
              .sort((a, b) => a.localId.localeCompare(b.localId)),
            deployments: [...deployments].sort((a, b) =>
              a.localId.localeCompare(b.localId),
            ),
          });
          pollBody.includeHeartbeat = true;
          if (nextInventorySignature !== this.inventorySignature) {
            pollBody.devices = devices;
            pollBody.deployments = deployments;
          }
          if (this.config.controllerName) {
            pollBody.name = this.config.controllerName;
          }
        }
        if (claimDue) {
          // Clear BEFORE the async poll so any signal arriving in-flight is preserved.
          this.workSignaled = false;
          attemptedClaim = true;
          pollBody.canClaim = true;
          pollBody.leaseId = randomUUID();
        }
        const response = await this.request("poll", pollBody);
        this.revokedSignalKey = null;
        if (heartbeatDue) {
          this.inventorySignature = nextInventorySignature;
          this.lastHeartbeat = Date.now();
        }
        if (claimDue) {
          this.lastClaim = Date.now();
          claim = response?.claim ?? null;
        }
        this.failures = 0;
        this.nextAttempt = 0;
      }

      if (unsynced) {
        const forceCancelCheck = this.cancelSignaled;
        this.cancelSignaled = false;
        await this.report(unsynced, { force: forceCancelCheck });
        return;
      }
      if (!claim) return;
      const prior = this.store.data.jobs.find(
        (j) => j.cloudJobId === claim.job._id && samePairing(j),
      );
      if (prior) {
        prior.cloudCompleted = false;
        await this.report(prior);
        return;
      }
      if (claim.reconcile) {
        await this.request("progress", {
          jobId: claim.job._id,
          leaseId: claim.job.leaseId,
          sequence: claim.job.lastSequence + 1,
          content: "",
          events: [],
          rounds: 0,
          promptTokens: 0,
          completionTokens: 0,
          status: "interrupted",
          error:
            "No durable local execution receipt. Not replayed automatically.",
        });
        return;
      }
      const models = await this.fleet.models();
      if (!models.models.some((m) => m.id === claim.deployment?.model))
        throw new Error(
          "Assigned deployment is not configured on this controller",
        );
      const s = this.store.createSession(
        claim.conversation.title,
        claim.conversation.mode,
      );
      s.cloudConversationId = claim.conversation._id;
      s.messages = claim.messages.slice(0, -1).map((m) => ({ ...m }));
      const j = this.store.enqueue(
        s.id,
        claim.job.prompt,
        `cloud:${claim.job._id}`,
        claim.job.maxTokens,
        {
          cloudConnectorId: pairing.connectorId,
          cloudSite: pairing.site,
          cloudJobId: claim.job._id,
          cloudLeaseId: claim.job.leaseId,
          cloudSequence: claim.job.lastSequence,
          requestedModel: claim.deployment.model,
        },
      );
      this.runner.wake();
      await this.report(j);
    } catch (e) {
      failed = true;
      if (attemptedClaim) this.workSignaled = true;
      this.failures++;
      this.nextAttempt =
        Date.now() + Math.min(30000, 1000 * 2 ** this.failures);
      // The relay retries quietly, so say why once instead of leaving the site to show
      // an offline controller with nothing in the log.
      if (e.message !== this.lastError)
        console.error(`Cloud relay paused: ${e.message}`);
      this.lastError = e.message;
      if (e.status === 401) {
        this.revokedSignalKey = this.signalKey;
        this.closeSignalSubscription();
        for (const j of this.store.data.jobs.filter(
          (j) => j.cloudJobId && ["running", "queued"].includes(j.status),
        ))
          this.runner.cancel(j.id);
      }
    } finally {
      // Once a pass reaches the cloud without failing, the same error is worth logging again.
      if (!failed && this.contacted) this.lastError = null;
      this.busy = false;
      if (this.pendingWake && !failed && !this.stopped) {
        this.pendingWake = false;
        queueMicrotask(() => void this.tick());
      }
    }
  }
  async report(j, { force = false } = {}) {
    // Only a job saved by an older controller can be this large. Its answer cannot be
    // stored whole, so it must not be presented as a complete one.
    const oversized = j.output.length > MAX_OUTPUT_CHARS;
    const status =
      j.status === "succeeded"
        ? oversized
          ? "failed"
          : "completed"
        : j.status === "queued"
          ? "running"
          : j.status;
    const error =
      oversized && j.status === "succeeded"
        ? "Answer exceeded the size the account can store. The full text is kept on the controller."
        : j.error;
    const final = ["completed", "failed", "cancelled", "interrupted"].includes(
      status,
    );
    const events = j.events
      .slice(-36)
      .map((e) => ({ tool: e.tool, status: e.status }));
    const eventSignature = JSON.stringify(events);
    const signature = JSON.stringify([
      j.output,
      eventSignature,
      j.rounds,
      j.usage,
      status,
      error,
    ]);
    const previous = this.reported.get(j.id);
    const now = Date.now();
    // Batch changed output at 2 seconds; retain cancellation checks and lease renewal
    // at 15 seconds (well under the 45s lease) when inference has not produced new text.
    if (
      !final &&
      !force &&
      previous &&
      now - previous.at <
        (signature === previous.signature
          ? PROGRESS_KEEPALIVE_MS
          : PROGRESS_BATCH_MS)
    )
      return;
    const sequence = (j.cloudSequence || 0) + 1;
    j.cloudSequence = sequence;
    this.store.save();
    const result = await this.request("progress", {
      jobId: j.cloudJobId,
      leaseId: j.cloudLeaseId,
      sequence,
      // The cloud rejects larger content, and a rejected report would be retried forever.
      ...(final || !previous || previous.output !== j.output
        ? { content: j.output.slice(0, MAX_OUTPUT_CHARS) }
        : {}),
      ...(!previous || previous.events !== eventSignature ? { events } : {}),
      rounds: j.rounds,
      promptTokens: j.usage.prompt_tokens,
      completionTokens: j.usage.completion_tokens,
      status,
      ...(error ? { error } : {}),
    });
    this.reported.set(j.id, {
      at: now,
      signature,
      output: j.output,
      events: eventSignature,
    });
    if (result.status === "cancelling") this.runner.cancel(j.id);
    if (
      ["completed", "failed", "cancelled", "interrupted"].includes(
        result.status,
      )
    ) {
      if (["running", "queued"].includes(j.status)) this.runner.cancel(j.id);
      this.reported.delete(j.id);
      j.cloudCompleted = true;
      this.store.save();
      // Immediately check whether another queued job was waiting for this runner slot.
      if (this.signalConnected) this.workSignaled = true;
    }
  }
}
