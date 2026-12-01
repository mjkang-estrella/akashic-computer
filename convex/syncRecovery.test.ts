/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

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
    await t.mutation(internal.sync.cancelRunningAudit, { reason: "operator", now: 10 });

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

describe("health alert delivery", () => {
  it("reports a transition again after its delivery failed", async () => {
    vi.stubEnv("CATALOG_ALERT_WEBHOOK_URL", "https://alerts.test/hook");
    const t = convexTest(schema, modules);
    await t.run((ctx) => ctx.db.insert("webhookEvents", {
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

    await expect(t.action(internal.health.checkCatalogHealth, {})).rejects.toThrow(/delivery failed/);
    const attempted = fetchMock.mock.calls.length;
    expect(attempted).toBeGreaterThan(0);
    expect((await t.run((ctx) => ctx.db.query("catalogHealthAlerts").collect()))
      .filter((alert) => alert.active)).toEqual([]);

    fetchMock.mockImplementation(async () => new Response("", { status: 200 }));
    const retried = await t.action(internal.health.checkCatalogHealth, {});
    expect(retried.activated).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "webhook_stale" }),
    ]));
    // Every alert was attempted the first time, not only the one before the failure.
    expect(retried.activated).toHaveLength(attempted);
    expect(await t.action(internal.health.checkCatalogHealth, {})).toEqual({ activated: [], resolved: [] });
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
