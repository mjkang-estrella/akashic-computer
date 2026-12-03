import { internal } from "./_generated/api";
import { internalMutation, internalQuery, query, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { v } from "convex/values";
import { credentialConnector, terminal } from "./workspaceAccess";
import { convexValuesEqual } from "./catalogSnapshot";
import { logIoMetrics } from "./ioMetrics";
import { jobState } from "./workspaceSchema";

const SIGNAL_HASH_RE = /^[a-f0-9]{64}$/;

async function ensureConnectorSignal(
  ctx: MutationCtx,
  connectorId: Doc<"connectors">["_id"],
  signalHash: string | undefined,
) {
  if (!signalHash || !SIGNAL_HASH_RE.test(signalHash)) return;
  const existing = await ctx.db
    .query("connectorSignals")
    .withIndex("by_connector", (q) => q.eq("connectorId", connectorId))
    .first();
  if (!existing) {
    await ctx.db.insert("connectorSignals", { connectorId, signalHash });
  } else if (existing.signalHash !== signalHash) {
    await ctx.db.patch(existing._id, { signalHash });
  }
}

/**
 * Lightweight reactive wake signal for a paired local controller.
 * Reads only the immutable `connectorSignals` mapping and `workspaceJobs`
 * status index — never `connectors` — so heartbeats do not re-trigger this query.
 * Returns a compact revision fingerprint (`""` when idle, or active job IDs by
 * state) so queued follow-up jobs and `running -> cancelling` transitions always
 * emit a fresh update even when a prior job was already active.
 */
export const workSignal = query({
  args: { signalHash: v.string() },
  returns: v.string(),
  handler: async (ctx, { signalHash }) => {
    if (!SIGNAL_HASH_RE.test(signalHash)) return "";
    const signal = await ctx.db
      .query("connectorSignals")
      .withIndex("by_signal_hash", (q) => q.eq("signalHash", signalHash))
      .unique();
    if (!signal) return "";
    const [queued, running, cancelling] = await Promise.all([
      ctx.db
        .query("workspaceJobs")
        .withIndex("by_connector_status", (q) =>
          q.eq("connectorId", signal.connectorId).eq("status", "queued"),
        )
        .first(),
      ctx.db
        .query("workspaceJobs")
        .withIndex("by_connector_status", (q) =>
          q.eq("connectorId", signal.connectorId).eq("status", "running"),
        )
        .first(),
      ctx.db
        .query("workspaceJobs")
        .withIndex("by_connector_status", (q) =>
          q.eq("connectorId", signal.connectorId).eq("status", "cancelling"),
        )
        .first(),
    ]);
    if (!queued && !running && !cancelling) return "";
    return `${queued?._id ?? ""}|${running?._id ?? ""}|${cancelling?._id ?? ""}`;
  },
});

export const enroll = internalMutation({
  args: { codeHash: v.string(), credentialHash: v.string(), name: v.string() },
  handler: async (ctx, a) => {
    if (
      a.name.length > 100 ||
      !/^[a-f0-9]{64}$/.test(a.credentialHash) ||
      !/^[a-f0-9]{64}$/.test(a.codeHash)
    )
      throw new Error("Invalid enrollment.");
    const e = await ctx.db
      .query("enrollments")
      .withIndex("by_code", (q) => q.eq("codeHash", a.codeHash))
      .unique();
    if (
      !e ||
      e.expiresAt < Date.now() ||
      e.connectorId ||
      (e.credentialHash && e.credentialHash !== a.credentialHash)
    )
      throw new Error("Enrollment code expired or already used.");
    await ctx.db.patch(e._id, {
      name: a.name,
      credentialHash: a.credentialHash,
    });
    return e._id;
  },
});
export const enrollmentStatus = internalQuery({
  args: { id: v.id("enrollments"), credentialHash: v.string() },
  handler: async (ctx, a) => {
    const e = await ctx.db.get(a.id);
    if (!e || e.credentialHash !== a.credentialHash || e.expiresAt < Date.now())
      throw new Error("Enrollment expired or invalid.");
    return e.connectorId
      ? { status: "approved", connectorId: e.connectorId }
      : { status: "pending" };
  },
});
const deviceValue = v.object({
  localId: v.string(),
  name: v.string(),
  role: v.string(),
  state: v.string(),
  status: v.string(),
  observedAt: v.optional(v.number()),
  hardware: v.optional(v.string()),
  memoryTotal: v.optional(v.number()),
  memoryAvailable: v.optional(v.number()),
  group: v.optional(v.string()),
  note: v.optional(v.string()),
});
const deploymentValue = v.object({
  localId: v.string(),
  model: v.string(),
  status: v.string(),
  artifactRepo: v.optional(v.string()),
});
type DeviceInput = {
  localId: string;
  name: string;
  role: string;
  state: string;
  status: string;
  observedAt?: number;
  hardware?: string;
  memoryTotal?: number;
  memoryAvailable?: number;
  group?: string;
  note?: string;
};
type DeploymentInput = {
  localId: string;
  model: string;
  status: string;
  artifactRepo?: string;
};

async function applyHeartbeat(
  ctx: MutationCtx,
  c: Doc<"connectors">,
  a: {
    name?: string;
    devices?: DeviceInput[];
    deployments?: DeploymentInput[];
  },
) {
  if ((a.devices?.length ?? 0) > 200 || (a.deployments?.length ?? 0) > 100)
    throw new Error("Inventory too large.");
  if (a.name && a.name.length > 100)
    throw new Error("Controller name too long.");
  await ctx.db.patch(c._id, {
    lastSeenAt: Date.now(),
    ...(a.devices
      ? { deviceInventoryVersion: (c.deviceInventoryVersion ?? 0) + 1 }
      : {}),
    ...(a.deployments
      ? {
          deploymentInventoryVersion: (c.deploymentInventoryVersion ?? 0) + 1,
        }
      : {}),
    ...(a.name ? { name: a.name } : {}),
  });
  if (a.devices) {
    const current = await ctx.db
      .query("devices")
      .withIndex("by_connector", (q) => q.eq("connectorId", c._id))
      .take(201);
    const deviceIds = new Set(a.devices.map((d) => d.localId));
    if (deviceIds.size !== a.devices.length)
      throw new Error("Duplicate device ID");
    for (const d of a.devices) {
      const fields = { ...d, ownerId: c.ownerId, connectorId: c._id };
      const old = await ctx.db
        .query("devices")
        .withIndex("by_connector_and_local", (q) =>
          q.eq("connectorId", c._id).eq("localId", d.localId),
        )
        .unique();
      if (old) {
        const previous = {
          ...old,
          _id: undefined,
          _creationTime: undefined,
          observedAt: undefined,
        };
        const next = {
          ...fields,
          _id: undefined,
          _creationTime: undefined,
          observedAt: undefined,
        };
        if (!convexValuesEqual(previous, next))
          await ctx.db.replace(old._id, fields);
      } else await ctx.db.insert("devices", fields);
    }
    for (const old of current)
      if (old.status !== "not-reported" && !deviceIds.has(old.localId))
        await ctx.db.patch(old._id, { status: "not-reported" });
    if (current.length > 200)
      await ctx.scheduler.runAfter(0, internal.connector.retireInventory, {
        connectorId: c._id,
        table: "devices",
        version: (c.deviceInventoryVersion ?? 0) + 1,
        localIds: [...deviceIds],
        cursor: null,
      });
  }
  if (a.deployments) {
    const prior = await ctx.db
      .query("deployments")
      .withIndex("by_connector", (q) => q.eq("connectorId", c._id))
      .take(101);
    const deploymentIds = new Set(a.deployments.map((d) => d.localId));
    if (deploymentIds.size !== a.deployments.length)
      throw new Error("Duplicate deployment ID");
    for (const d of a.deployments) {
      const fields = {
        ...d,
        ownerId: c.ownerId,
        connectorId: c._id,
        observedAt: Date.now(),
      };
      const old = await ctx.db
        .query("deployments")
        .withIndex("by_connector_and_local", (q) =>
          q.eq("connectorId", c._id).eq("localId", d.localId),
        )
        .unique();
      if (old) {
        const previous = {
          ...old,
          _id: undefined,
          _creationTime: undefined,
          observedAt: undefined,
        };
        const next = {
          ...fields,
          _id: undefined,
          _creationTime: undefined,
          observedAt: undefined,
        };
        if (!convexValuesEqual(previous, next))
          await ctx.db.replace(old._id, fields);
      } else await ctx.db.insert("deployments", fields);
    }
    for (const old of prior)
      if (old.status !== "unavailable" && !deploymentIds.has(old.localId))
        await ctx.db.patch(old._id, { status: "unavailable" });
    if (prior.length > 100)
      await ctx.scheduler.runAfter(0, internal.connector.retireInventory, {
        connectorId: c._id,
        table: "deployments",
        version: (c.deploymentInventoryVersion ?? 0) + 1,
        localIds: [...deploymentIds],
        cursor: null,
      });
  }
}

async function applyClaim(
  ctx: MutationCtx,
  c: Doc<"connectors">,
  leaseId: string,
) {
  // An existing lease is never assigned to a different execution. Reconnect must reconcile it.
  for (const status of ["running", "cancelling"] as const) {
    const j = await ctx.db
      .query("workspaceJobs")
      .withIndex("by_connector_status", (q) =>
        q.eq("connectorId", c._id).eq("status", status),
      )
      .first();
    if (j)
      return {
        job: j,
        reconcile: true,
        conversation: await ctx.db.get(j.conversationId),
        deployment: await ctx.db.get(j.deploymentId),
        messages: [],
      };
  }
  const j = await ctx.db
    .query("workspaceJobs")
    .withIndex("by_connector_status", (q) =>
      q.eq("connectorId", c._id).eq("status", "queued"),
    )
    .first();
  if (!j) return null;
  const d = await ctx.db.get(j.deploymentId);
  if (!d || d.connectorId !== c._id || d.status !== "online") {
    // Retire this entry so the next poll can advance without scanning an unbounded queue.
    await ctx.db.patch(j._id, {
      status: "failed",
      finishedAt: Date.now(),
      error:
        "Deployment is unavailable. Restore the model and submit a new request.",
    });
    return null;
  }
  const patch = {
    status: "running" as const,
    leaseId,
    leaseUntil: Date.now() + 45000,
    startedAt: Date.now(),
  };
  await ctx.db.patch(j._id, patch);
  const messages = await ctx.db
    .query("workspaceMessages")
    .withIndex("by_conversation", (q) =>
      q.eq("conversationId", j.conversationId),
    )
    .order("desc")
    .take(12);
  return {
    job: { ...j, ...patch },
    reconcile: false,
    conversation: await ctx.db.get(j.conversationId),
    deployment: d,
    messages: messages
      .reverse()
      .filter((m) => !m.partial)
      .map((m) => ({ role: m.role, content: m.content })),
  };
}

export const heartbeat = internalMutation({
  args: {
    name: v.optional(v.string()),
    credentialHash: v.string(),
    signalHash: v.optional(v.string()),
    devices: v.optional(v.array(deviceValue)),
    deployments: v.optional(v.array(deploymentValue)),
  },
  returns: v.object({ connectorId: v.id("connectors") }),
  handler: async (ctx, a) => {
    const c = await credentialConnector(ctx, a.credentialHash);
    await ensureConnectorSignal(ctx, c._id, a.signalHash);
    await applyHeartbeat(ctx, c, a);
    await logIoMetrics(ctx, "connector.heartbeat");
    return { connectorId: c._id };
  },
});
export const claim = internalMutation({
  args: { credentialHash: v.string(), leaseId: v.string() },
  handler: async (ctx, a) => {
    const c = await credentialConnector(ctx, a.credentialHash);
    return applyClaim(ctx, c, a.leaseId);
  },
});
export const poll = internalMutation({
  args: {
    credentialHash: v.string(),
    signalHash: v.optional(v.string()),
    includeHeartbeat: v.optional(v.boolean()),
    name: v.optional(v.string()),
    devices: v.optional(v.array(deviceValue)),
    deployments: v.optional(v.array(deploymentValue)),
    canClaim: v.optional(v.boolean()),
    leaseId: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const c = await credentialConnector(ctx, a.credentialHash);
    await ensureConnectorSignal(ctx, c._id, a.signalHash);
    const shouldHeartbeat =
      a.includeHeartbeat === true ||
      a.devices !== undefined ||
      a.deployments !== undefined ||
      a.name !== undefined;
    if (shouldHeartbeat) await applyHeartbeat(ctx, c, a);
    const claimed =
      a.canClaim && a.leaseId ? await applyClaim(ctx, c, a.leaseId) : null;
    await logIoMetrics(ctx, "connector.poll");
    return { connectorId: c._id, claim: claimed };
  },
});
export const progress = internalMutation({
  args: {
    credentialHash: v.string(),
    jobId: v.id("workspaceJobs"),
    leaseId: v.string(),
    sequence: v.number(),
    content: v.optional(v.string()),
    events: v.optional(
      v.array(v.object({ tool: v.string(), status: v.string() })),
    ),
    rounds: v.number(),
    promptTokens: v.number(),
    completionTokens: v.number(),
    status: jobState,
    error: v.optional(v.string()),
  },
  returns: v.object({ status: jobState }),
  handler: async (ctx, a) => {
    const c = await credentialConnector(ctx, a.credentialHash);
    const j = await ctx.db.get(a.jobId);
    if (!j || j.connectorId !== c._id || j.leaseId !== a.leaseId)
      throw new Error("Invalid execution lease.");
    if (terminal(j.status)) return { status: j.status };
    if (a.sequence <= j.lastSequence) return { status: j.status };
    if (
      (a.content?.length ?? 0) > 300000 ||
      (a.events?.length ?? 0) > 36 ||
      !["running", "completed", "failed", "cancelled", "interrupted"].includes(
        a.status,
      )
    )
      throw new Error("Invalid progress update.");
    const final = terminal(a.status);
    if (final && a.content === undefined)
      throw new Error("Final output required");
    const status =
      j.status === "cancelling"
        ? final
          ? "cancelled"
          : "cancelling"
        : a.status;
    await ctx.db.patch(j._id, {
      lastSequence: a.sequence,
      status,
      leaseUntil: Date.now() + 45000,
      rounds: a.rounds,
      promptTokens: a.promptTokens,
      completionTokens: a.completionTokens,
      ...(final ? { finishedAt: Date.now() } : {}),
      ...(a.error ? { error: a.error.slice(0, 1000) } : {}),
    });
    // Lease-only updates must not read or invalidate accumulated output.
    if (!final && a.content === undefined && a.events === undefined) {
      await logIoMetrics(ctx, "connector.progress.keepalive");
      return { status };
    }
    const output = await ctx.db
      .query("jobOutput")
      .withIndex("by_job", (q) => q.eq("jobId", j._id))
      .unique();
    if (final) {
      if (a.content)
        await ctx.db.insert("workspaceMessages", {
          ownerId: j.ownerId,
          conversationId: j.conversationId,
          jobId: j._id,
          role: "assistant",
          content: a.content,
          partial: status !== "completed",
        });
      if (output) await ctx.db.delete(output._id);
    } else if (output) {
      const patch = {
        ...(a.content !== undefined && a.content !== output.content
          ? { content: a.content }
          : {}),
        ...(a.events !== undefined &&
        !convexValuesEqual(a.events, output.events)
          ? { events: a.events }
          : {}),
      };
      if (Object.keys(patch).length) await ctx.db.patch(output._id, patch);
    } else
      await ctx.db.insert("jobOutput", {
        jobId: j._id,
        content: a.content ?? "",
        events: a.events ?? [],
      });
    await logIoMetrics(ctx, "connector.progress");
    return { status };
  },
});

// Historical inventory can outgrow the size of a single reported snapshot.
// Retire it in bounded pages; a newer snapshot invalidates older cleanup jobs.
export const retireInventory = internalMutation({
  args: {
    connectorId: v.id("connectors"),
    table: v.union(v.literal("devices"), v.literal("deployments")),
    version: v.number(),
    localIds: v.array(v.string()),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const c = await ctx.db.get(args.connectorId);
    const version =
      args.table === "devices"
        ? c?.deviceInventoryVersion
        : c?.deploymentInventoryVersion;
    if (!c || c.revokedAt || version !== args.version) return null;
    const page = await ctx.db
      .query(args.table)
      .withIndex("by_connector", (q) => q.eq("connectorId", c._id))
      .paginate({
        cursor: args.cursor,
        numItems: 100,
        maximumBytesRead: 500_000,
      });
    const reported = new Set(args.localIds);
    const status = args.table === "devices" ? "not-reported" : "unavailable";
    for (const row of page.page)
      if (!reported.has(row.localId) && row.status !== status)
        await ctx.db.patch(row._id, { status });
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, internal.connector.retireInventory, {
        ...args,
        cursor: page.continueCursor,
      });
    return null;
  },
});
