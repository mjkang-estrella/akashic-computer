/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { publishableEntry } from "../src/lib/atlas/published";
import { CATALOG_FIXTURES } from "../test/catalogFixture";

const modules = import.meta.glob("./**/*.*s");
const HASH_A = "a".repeat(64);
const SIGNAL_A = "b".repeat(64);

describe("Convex load optimizations", () => {
  it("supports combined connector.poll, workSignal wake, revocation cleanup, bundle read, and onlineDeployments", async () => {
    vi.stubEnv("WORKSPACE_ACCESS_MODE", "github");
    try {
      const t = convexTest(schema, modules);
      const { userId, connectorId } = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", { name: "Owner" });
        await ctx.db.insert("accountOwners", { userId, githubId: "42", status: "active" });
        const connectorId = await ctx.db.insert("connectors", {
          ownerId: userId,
          name: "zima",
          credentialHash: HASH_A,
          lastSeenAt: 0,
        });
        return { userId, connectorId };
      });

      // Before first poll registers signalHash, workSignal is empty.
      expect(await t.query(api.connector.workSignal, { signalHash: SIGNAL_A })).toBe("");

      // Single poll registers signalHash, updates inventory, and checks for work in one mutation.
      const firstPoll = await t.mutation(internal.connector.poll, {
        credentialHash: HASH_A,
        signalHash: SIGNAL_A,
        includeHeartbeat: true,
        devices: [{ localId: "zima", name: "Zima", role: "controller", state: "observed", status: "online" }],
        deployments: [{ localId: "qwen", model: "Qwen3", status: "online", artifactRepo: "Qwen/Qwen3-8B" }],
        canClaim: true,
        leaseId: "lease-1",
      });
      expect(firstPoll.connectorId).toBe(connectorId);
      expect(firstPoll.claim).toBeNull();
      expect(await t.query(api.connector.workSignal, { signalHash: SIGNAL_A })).toBe("");

      // Batched onlineDeployments returns all online artifact repos in one query.
      const asOwner = t.withIdentity({ subject: `${userId}|s1` });
      const online = await asOwner.query(api.workspace.onlineDeployments, {});
      expect(online).toHaveLength(1);
      expect(online[0].repo).toBe("Qwen/Qwen3-8B");

      // Submitting a job produces a non-empty workSignal fingerprint immediately.
      const conversationId = await asOwner.mutation(api.workspace.createConversation, {
        deploymentId: online[0].id,
        mode: "chat",
      });
      const jobId = await asOwner.mutation(api.workspace.submitJob, {
        conversationId,
        text: "hello",
        key: "job-key-0001",
        maxTokens: 512,
      });
      const queuedSignal = await t.query(api.connector.workSignal, { signalHash: SIGNAL_A });
      expect(queuedSignal).toBe(`${jobId}||`);

      // Bundled client-read returns overview + sessions + session in one call.
      const bundle = await t.query(internal.connectorClient.read, {
        credentialHash: HASH_A,
        operation: "bundle",
        conversationId,
      });
      expect(bundle).toMatchObject({
        overview: { connectors: [{ id: connectorId }] },
        sessions: [{ _id: conversationId }],
        session: { conversation: { _id: conversationId } },
      });

      // Combined poll claims the queued job in one call and advances the signal fingerprint.
      const secondPoll = await t.mutation(internal.connector.poll, {
        credentialHash: HASH_A,
        canClaim: true,
        leaseId: "lease-2",
      });
      expect(secondPoll.claim?.job.prompt).toBe("hello");
      const runningSignal = await t.query(api.connector.workSignal, { signalHash: SIGNAL_A });
      expect(runningSignal).toBe(`|${jobId}|`);
      expect(runningSignal).not.toBe(queuedSignal);

      // Cancelling the running job emits a distinct fingerprint so the relay wakes immediately.
      await asOwner.mutation(api.workspace.cancelJob, { id: jobId });
      expect(await t.query(api.connector.workSignal, { signalHash: SIGNAL_A })).toBe(`||${jobId}`);

      // Revoking the connector removes its signal row so workSignal returns "" immediately.
      await asOwner.mutation(api.workspace.revokeConnector, { id: connectorId });
      expect(await t.query(api.connector.workSignal, { signalHash: SIGNAL_A })).toBe("");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("evaluates health without no-op writes and skips empty revalidation flushes", async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert("monitoredSources", {
        owner: "Qwen",
        ownerKey: "qwen",
        displayName: "Qwen",
        role: "creator",
        enabled: true,
        familyIds: ["qwen"],
        lastSuccessAt: now - 60_000,
      });
      await ctx.db.insert("catalogSnapshotState", {
        key: "public",
        revision: "rev-1",
        syncedAt: now - 30_000,
      });
    });

    // Public status returns minimal payload without scanning webhookEvents or syncRuns.
    expect(await t.query(api.catalog.publicStatus, { now })).toEqual({
      syncedAt: now - 30_000,
      catalogStale: false,
    });

    // First evaluation initializes alerts; second evaluation is a no-op with 0 transitions.
    const first = await t.mutation(internal.health.evaluateCatalogHealth, {});
    expect(first).toEqual({ activated: [], resolved: [] });
    const firstRows = await t.run((ctx) => ctx.db.query("catalogHealthAlerts").collect());
    const second = await t.mutation(internal.health.evaluateCatalogHealth, {});
    expect(second).toEqual({ activated: [], resolved: [] });
    const secondRows = await t.run((ctx) => ctx.db.query("catalogHealthAlerts").collect());
    expect(secondRows.map((r) => r.lastCheckedAt)).toEqual(firstRows.map((r) => r.lastCheckedAt));

    // Empty revalidation queue schedules no action.
    vi.stubEnv("CATALOG_REVALIDATE_URL", "https://example.test/api/revalidate");
    vi.stubEnv("CATALOG_REVALIDATE_SECRET", "secret");
    try {
      expect(await t.mutation(internal.siteRevalidation.scheduleFlushIfPending, { includeListWide: true })).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("skips catalogEntries scan on unchanged recipe revisions and prunes old sync history", async () => {
    const t = convexTest(schema, modules);
    const entry = publishableEntry(CATALOG_FIXTURES[0]);
    const now = 60 * 24 * 60 * 60 * 1000;
    await t.run(async (ctx) => {
      await ctx.db.insert("catalogEntries", {
        slug: entry.slug,
        familyId: entry.family.id,
        releaseId: entry.release.id,
        sizeLabel: entry.size.label,
        sourceRepos: entry.artifacts.map((a) => a.repo),
        updatedAt: entry.timestamp,
        payload: entry,
        publishedAt: 1,
        sourceRevision: "seed",
      });
      await ctx.db.insert("deploymentRecipeSyncState", {
        provider: "sglang",
        sourceRevision: "rev-1",
        recipeIds: ["r1"],
        status: "running",
        lastSuccessAt: 100,
        inserted: 0,
        updated: 0,
        removed: 0,
        matchedEntries: 1,
      });
      await ctx.db.insert("deploymentRecipes", {
        provider: "sglang",
        runtime: "SGLang",
        upstreamId: "r1",
        title: "Test",
        publisher: "SGLang",
        description: "Test",
        recipeUrl: "https://example.test/r1",
        sourceUrl: "https://example.test/r1",
        sourceSha: "rev-1",
        contentHash: "h1",
        tasks: [],
        features: [],
        hardware: [],
        variants: [],
        artifactRepos: [entry.artifacts[0].repo],
        available: true,
        lastSyncedAt: 100,
      });
      // Old settled webhook + recent webhook + old completed syncRun + running syncRun.
      await ctx.db.insert("webhookEvents", {
        dedupeKey: "old",
        repoId: "r1",
        repoName: "Qwen/Qwen3-8B",
        owner: "Qwen",
        scope: "repo.content",
        action: "update",
        status: "processed",
        receivedAt: now - 20 * 24 * 60 * 60 * 1000,
      });
      await ctx.db.insert("webhookEvents", {
        dedupeKey: "recent",
        repoId: "r1",
        repoName: "Qwen/Qwen3-8B",
        owner: "Qwen",
        scope: "repo.content",
        action: "update",
        status: "processed",
        receivedAt: now - 60_000,
      });
      await ctx.db.insert("syncRuns", {
        kind: "webhook",
        status: "success",
        startedAt: now - 20 * 24 * 60 * 60 * 1000,
        discovered: 1,
        changed: 0,
        published: 0,
        skipped: 0,
        failed: 0,
        retries: 0,
      });
      await ctx.db.insert("syncRuns", {
        kind: "audit",
        status: "running",
        startedAt: now - 40 * 24 * 60 * 60 * 1000,
        discovered: 0,
        changed: 0,
        published: 0,
        skipped: 0,
        failed: 0,
        retries: 0,
      });
      await ctx.db.insert("sourceRepositories", {
        repoId: "id-1",
        repoName: "Qwen/Qwen3-8B",
        owner: "Qwen",
        headSha: "sha-1",
        private: false,
        gated: false,
        disabled: false,
        status: "published",
        missingCount: 0,
        lastSeenAt: now,
      });
    });

    // beginSync must preserve matchedEntries so unchanged finalizeSync does not zero it.
    await t.mutation(internal.deploymentRecipeSync.beginSync, {
      provider: "sglang",
      sourceRevision: "rev-2",
      now: 200,
    });
    const unchanged = await t.mutation(internal.deploymentRecipeSync.finalizeSync, {
      provider: "sglang",
      sourceRevision: "rev-2",
      recipeIds: ["r1"],
      inserted: 0,
      updated: 0,
      initialSync: false,
      now: 200,
    });
    expect(unchanged).toEqual({ removed: 0, matchedEntries: 1, changedEntries: 0 });

    // Batch owner query returns compact repo metadata for auditSource.
    expect(await t.query(internal.sync.sourceReposByOwner, { owner: "Qwen" })).toEqual([
      { repoName: "Qwen/Qwen3-8B", headSha: "sha-1", status: "published", missingCount: 0 },
    ]);

    // History pruning removes old settled webhooks and completed runs while preserving recent/running ones.
    const pruned = await t.mutation(internal.sync.pruneSyncHistory, { now });
    expect(pruned).toEqual({ deletedWebhooks: 1, deletedRuns: 1 });
    const remainingEvents = await t.run((ctx) => ctx.db.query("webhookEvents").collect());
    expect(remainingEvents.map((e) => e.dedupeKey)).toEqual(["recent"]);
    const remainingRuns = await t.run((ctx) => ctx.db.query("syncRuns").collect());
    expect(remainingRuns).toHaveLength(1);
    expect(remainingRuns[0].status).toBe("running");
  });
});
