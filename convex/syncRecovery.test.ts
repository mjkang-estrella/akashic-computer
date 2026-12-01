/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { classifyHuggingFaceRepo, compactClassification } from "../src/lib/atlas/huggingface";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const HOUR = 60 * 60 * 1000;
const auditRun = (startedAt: number, sourceOwners: string[]) => ({
  kind: "audit" as const,
  status: "running" as const,
  startedAt,
  discovered: 0,
  changed: 0,
  published: 0,
  skipped: 0,
  failed: 0,
  retries: 0,
  expectedSources: sourceOwners.length,
  completedSources: 0,
  sourceOwners,
  sourcePaceMs: 30_000,
});
const qwenSource = {
  owner: "Qwen",
  ownerKey: "qwen",
  displayName: "Qwen",
  role: "creator" as const,
  enabled: true,
  familyIds: ["qwen"],
};
const sourceRepo = (repoId: string, repoName: string, status: "skipped" | "missing", headSha: string) => ({
  repoId,
  repoName,
  owner: "Qwen",
  headSha,
  private: false,
  gated: false,
  disabled: false,
  status,
  missingCount: status === "missing" ? 3 : 0,
  lastSeenAt: 1,
});

describe("audit recovery", () => {
  it("replaces an audit that stopped making progress but not one still running", async () => {
    const t = convexTest(schema, modules);
    const fresh = await t.run((ctx) => ctx.db.insert("syncRuns", auditRun(Date.now() - HOUR, [])));
    expect(await t.mutation(internal.sync.startDailyAudit, {})).toEqual({ scheduled: false, runId: fresh });

    await t.run((ctx) => ctx.db.patch(fresh, { startedAt: Date.now() - 7 * HOUR }));
    const next = await t.mutation(internal.sync.startDailyAudit, {});
    expect(next.scheduled).toBe(true);
    expect(next.runId).not.toBe(fresh);
    expect(await t.run((ctx) => ctx.db.get(fresh))).toMatchObject({
      status: "degraded",
      completedAt: expect.any(Number),
    });
  });

  it("does not let a late source reopen a cancelled audit", async () => {
    const t = convexTest(schema, modules);
    const runId = await t.run(async (ctx) => {
      await ctx.db.insert("monitoredSources", qwenSource);
      return await ctx.db.insert("syncRuns", auditRun(Date.now(), ["Qwen", "Other"]));
    });
    await t.run((ctx) => ctx.db.insert("sourceRepositories", sourceRepo("hub-1", "Qwen/Qwen3-8B-lora", "skipped", "newer")));
    await t.mutation(internal.sync.cancelRunningAudit, { reason: "operator", now: 10 });

    // A snapshot fetched before the cancellation must not replace what is stored now.
    expect(await t.mutation(internal.sync.applyRepoResult, {
      classification: compactClassification(classifyHuggingFaceRepo(
        { id: "Qwen/Qwen3-8B-lora", author: "Qwen", sha: "older" },
        { owner: "Qwen", role: "creator", familyIds: ["qwen"] },
      )),
      sourceOwner: "Qwen",
      runId,
      now: 15,
    })).toEqual({ status: "skipped", reason: "audit run is no longer active" });
    await t.mutation(internal.sync.markAuditMissing, { owner: "Qwen", seen: [], runId, now: 15 });
    expect(await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("sourceRepositories").first()))
      .toMatchObject({ headSha: "newer", missingCount: 0 });

    await t.mutation(internal.sync.recordAuditRetry, {
      runId, owner: "Qwen", message: "late retry", nextRetryAt: 30, now: 20,
    });
    expect(await t.mutation(internal.sync.finishAuditSource, {
      runId, owner: "Qwen", success: true, discovered: 4, changed: 1, published: 1, skipped: 0, now: 20,
    })).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({
      status: "degraded",
      message: "operator",
      completedSources: 0,
      discovered: 0,
      retries: 0,
    });
  });

  it("keeps the stable repository ID, restores a returned repository, and leaves removed ones alone", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const runId = await t.run(async (ctx) => {
      await ctx.db.insert("monitoredSources", qwenSource);
      await ctx.db.insert("sourceRepositories", sourceRepo("hub-1", "Qwen/Qwen3-8B-lora", "skipped", "old"));
      await ctx.db.insert("sourceRepositories", sourceRepo("hub-2", "Qwen/Qwen3-4B-lora", "missing", "same"));
      await ctx.db.insert("sourceRepositories", sourceRepo("hub-3", "Qwen/Removed-lora", "missing", "gone"));
      await ctx.db.insert("sourceRepositories", sourceRepo("hub-4", "Qwen/Vanished-lora", "skipped", "gone"));
      return await ctx.db.insert("syncRuns", auditRun(Date.now(), ["Qwen"]));
    });
    const listed = [
      { id: "Qwen/Qwen3-8B-lora", author: "Qwen", sha: "new" },
      { id: "Qwen/Qwen3-4B-lora", author: "Qwen", sha: "same" },
    ];
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/api/models?author=")) return Response.json(listed);
      const repo = listed.find((item) => url.includes(`/api/models/${item.id}?`));
      return repo ? Response.json(repo) : new Response("", { status: 404 });
    }));

    await t.action(internal.sync.auditSource, { runId, owner: "Qwen", attempt: 0 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const repos = await t.run((ctx) => ctx.db.query("sourceRepositories").collect());
    const byName = (name: string) => repos.find((repo) => repo.repoName === name);
    expect(byName("Qwen/Qwen3-8B-lora")).toMatchObject({ repoId: "hub-1", headSha: "new" });
    expect(byName("Qwen/Qwen3-4B-lora")).toMatchObject({ repoId: "hub-2", status: "skipped", missingCount: 0 });
    expect(byName("Qwen/Removed-lora")).toMatchObject({ status: "missing", missingCount: 3 });
    expect(byName("Qwen/Vanished-lora")).toMatchObject({ status: "skipped", missingCount: 1 });
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({ status: "success", changed: 0 });
  });
});

describe("webhook recovery", () => {
  it("processes a removed repository that returns at the commit already recorded", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const eventId = await t.run(async (ctx) => {
      await ctx.db.insert("monitoredSources", qwenSource);
      await ctx.db.insert("sourceRepositories", {
        ...sourceRepo("hub-2", "Qwen/Qwen3-4B-lora", "missing", "same"),
        weightManifestHash: "manifest",
        weightsLastModifiedAt: 1,
      });
      return await ctx.db.insert("webhookEvents", {
        dedupeKey: "hub-2:repo:update:same",
        repoId: "hub-2",
        repoName: "Qwen/Qwen3-4B-lora",
        owner: "Qwen",
        scope: "repo",
        action: "update",
        status: "pending",
        receivedAt: 1,
      });
    });
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) =>
      String(input).includes("/api/models/Qwen/Qwen3-4B-lora?")
        ? Response.json({ id: "Qwen/Qwen3-4B-lora", author: "Qwen", sha: "same" })
        : new Response("", { status: 404 })));

    await t.action(internal.sync.processWebhook, { eventId, attempt: 0 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    // The unchanged-commit shortcut would have left it missing.
    expect(await t.run((ctx) => ctx.db.query("sourceRepositories").first()))
      .toMatchObject({ repoId: "hub-2", status: "skipped", missingCount: 0 });
    expect(await t.run((ctx) => ctx.db.get(eventId))).toMatchObject({ status: "processed" });
  });
});

describe("health alert delivery", () => {
  it("reports a transition again after its delivery failed without changing the recorded state", async () => {
    vi.stubEnv("CATALOG_ALERT_WEBHOOK_URL", "https://alerts.test/hook");
    const t = convexTest(schema, modules);
    const eventId = await t.run((ctx) => ctx.db.insert("webhookEvents", {
      dedupeKey: "stuck",
      repoId: "stuck",
      repoName: "Qwen/stuck",
      owner: "Qwen",
      scope: "repo",
      action: "update",
      status: "pending",
      receivedAt: 1,
    }));
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const alert = (kind: string) => t.run(async (ctx) =>
      (await ctx.db.query("catalogHealthAlerts").collect()).find((row) => row.kind === kind));

    // With no sources and a stuck webhook, two alerts activate; both must be attempted.
    await expect(t.action(internal.health.checkCatalogHealth, {})).rejects.toThrow(/delivery failed/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await alert("webhook_stale")).toMatchObject({ active: true, deliveryPending: true });

    fetchMock.mockImplementation(async () => new Response("", { status: 200 }));
    const retried = await t.action(internal.health.checkCatalogHealth, {});
    expect(retried.activated.map((item) => item.kind).sort()).toEqual(["catalog_stale", "webhook_stale"]);
    expect(await t.action(internal.health.checkCatalogHealth, {})).toEqual({ activated: [], resolved: [] });

    // A failed "resolved" notice keeps the alert resolved and is sent again.
    await t.run((ctx) => ctx.db.patch(eventId, { status: "processed" }));
    fetchMock.mockImplementation(async () => new Response("", { status: 500 }));
    await expect(t.action(internal.health.checkCatalogHealth, {})).rejects.toThrow(/delivery failed/);
    expect(await alert("webhook_stale")).toMatchObject({ active: false, deliveryPending: true });
    fetchMock.mockImplementation(async () => new Response("", { status: 200 }));
    expect((await t.action(internal.health.checkCatalogHealth, {})).resolved)
      .toEqual([expect.objectContaining({ kind: "webhook_stale" })]);
    expect((await alert("webhook_stale"))?.deliveryPending).toBeUndefined();
  });
});

describe("deployment recipe sync", () => {
  it("keeps published recipes when the upstream index comes back empty", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => ctx.db.insert("deploymentRecipeSyncState", {
      provider: "vllm",
      sourceRevision: "a".repeat(40),
      recipeIds: ["Qwen/Qwen3-8B"],
      status: "success",
      lastSuccessAt: 1,
      inserted: 1,
      updated: 0,
      removed: 0,
      matchedEntries: 0,
    }));
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) =>
      String(input).endsWith("/commits/main.atom")
        ? new Response(`<id>tag:github.com,2008:Grit::Commit/${"b".repeat(40)}</id>`)
        : Response.json({})));

    await expect(t.action(internal.deploymentRecipeSync.syncVllm, {})).rejects.toThrow(/returned no recipes/);
    expect(await t.run((ctx) => ctx.db.query("deploymentRecipeSyncState").first())).toMatchObject({
      status: "failed",
      recipeIds: ["Qwen/Qwen3-8B"],
      lastSuccessAt: 1,
    });
  });
});
