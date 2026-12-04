/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { classifyHuggingFaceRepo, compactClassification } from "../src/lib/atlas/huggingface";
import { publishableEntry } from "../src/lib/atlas/published";
import { MINIMAX_H3_ENTRY, QWEN_ENTRY } from "../test/catalogFixture";
import { expectCatalogSummariesConsistent } from "../test/catalogInvariants";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.restoreAllMocks());

async function monitoredTest() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert("monitoredSources", {
      owner: "Qwen",
      ownerKey: "qwen",
      displayName: "Qwen",
      role: "creator",
      enabled: true,
      familyIds: ["qwen"],
    });
  });
  return t;
}

/** Publishes the Qwen entry with normalized rows for its canonical repository, which is returned. */
async function seedPublishedQwen(t: Awaited<ReturnType<typeof monitoredTest>>) {
  const entry = QWEN_ENTRY;
  const canonicalRepo = entry.artifacts[0].repo;
  await t.run(async (ctx) => {
    const familyId = await ctx.db.insert("modelFamilies", {
      slug: entry.family.id,
      name: entry.family.name,
      vendor: entry.family.vendor,
      summary: entry.family.tags,
      modalities: [],
      tags: [],
    });
    const releaseId = await ctx.db.insert("modelReleases", {
      familyId,
      slug: entry.release.id,
      name: entry.release.name,
    });
    const sizeId = await ctx.db.insert("modelSizes", {
      releaseId,
      slug: entry.slug,
      label: entry.size.label,
      parameterCountB: entry.size.paramsB,
    });
    const variantId = await ctx.db.insert("modelVariants", {
      sizeId,
      slug: "test",
      name: entry.artifacts[0].variant,
      variantKind: "other",
    });
    await ctx.db.insert("artifacts", {
      variantId,
      huggingFaceRepo: canonicalRepo,
      format: entry.artifacts[0].format,
      uploaderKind: "official",
      runtimeSupport: [],
      available: true,
      confidence: "verified",
    });
    await ctx.db.insert("sourceRepositories", {
      repoId: canonicalRepo,
      repoName: canonicalRepo,
      owner: canonicalRepo.split("/")[0],
      private: false,
      gated: false,
      disabled: false,
      status: "published",
      missingCount: 0,
      lastSeenAt: 1,
    });
    await ctx.db.insert("catalogEntries", {
      slug: entry.slug,
      familyId: entry.family.id,
      releaseId: entry.release.id,
      sizeLabel: entry.size.label,
      sourceRepos: entry.artifacts.map((artifact) => artifact.repo),
      updatedAt: entry.timestamp,
      payload: publishableEntry(entry),
      publishedAt: 1,
      sourceRevision: "seed",
    });
  });
  return canonicalRepo;
}

const qwenRule = { owner: "Qwen", role: "creator" as const, familyIds: ["qwen"] };
function qwenRepo(overrides: Record<string, unknown> = {}) {
  return {
    id: "Qwen/Qwen3-8B",
    author: "Qwen",
    sha: "description-sha",
    createdAt: "2025-05-01T00:00:00.000Z",
    lastModified: "2026-07-31T12:00:00.000Z",
    _akashicWeightManifestHash: "manifest-v1",
    _akashicWeightsLastModified: "2026-07-21T17:02:54.000Z",
    _akashicWeightCommitSha: "weights-sha",
    pipeline_tag: "text-generation",
    tags: ["license:apache-2.0"],
    siblings: [{ rfilename: "model.safetensors" }],
    safetensors: { parameters: { BF16: 8_000_000_000 } },
    cardData: { license: "apache-2.0" },
    config: { max_position_embeddings: 32768 },
    ...overrides,
  };
}

describe("webhook ingestion", () => {
  beforeEach(() => {
    process.env.HF_WEBHOOK_SECRET = "test-secret";
  });

  it("rejects an invalid secret before accepting the body", async () => {
    const t = await monitoredTest();
    const response = await t.fetch("/webhooks/huggingface", {
      method: "POST",
      headers: { "X-Webhook-Secret": "wrong", "Content-Type": "application/json" },
      body: "not-json",
    });
    expect(response.status).toBe(401);
  });

  it("accepts a signed main-branch delivery and ignores pull-request-only activity", async () => {
    const t = await monitoredTest();
    const payload = {
      event: { scope: "repo.content", action: "update" },
      repo: { id: "stable", name: "Qwen/Qwen3-8B", type: "model", headSha: "sha" },
      updatedRefs: [{ ref: "refs/heads/main", newSha: "sha" }],
    };
    const response = await t.fetch("/webhooks/huggingface", {
      method: "POST",
      headers: { "X-Webhook-Secret": "test-secret", "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ accepted: true, status: "accepted" });

    const ignored = await t.fetch("/webhooks/huggingface", {
      method: "POST",
      headers: { "X-Webhook-Secret": "test-secret", "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, updatedRefs: [{ ref: "refs/pull/8/head", newSha: "pr" }] }),
    });
    expect(ignored.status).toBe(202);
    expect(await ignored.json()).toMatchObject({ accepted: false, status: "ignored" });
  });

  it("accepts a valid delivery and makes a replay an idempotent no-op", async () => {
    const t = await monitoredTest();
    const args = {
      dedupeKey: "stable:repo:update:sha",
      repoId: "stable",
      repoName: "Qwen/Qwen3-8B",
      owner: "Qwen",
      scope: "repo",
      action: "update",
      headSha: "sha",
      receivedAt: 1_000,
    };
    expect(await t.mutation(internal.webhooks.receive, args)).toMatchObject({ status: "accepted" });
    expect(await t.mutation(internal.webhooks.receive, { ...args, receivedAt: 2_000 })).toMatchObject({ status: "duplicate" });
    const events = await t.run(async (ctx) => await ctx.db.query("webhookEvents").collect());
    expect(events).toHaveLength(1);
    const state = await t.run(async (ctx) => await ctx.db.query("catalogState").first());
    expect(state?.lastWebhookAt).toBe(2_000);
  });

  it("coalesces a burst by stable repository ID and retains the newest event", async () => {
    const t = await monitoredTest();
    const first = {
      dedupeKey: "stable:repo:update:a",
      repoId: "stable",
      repoName: "Qwen/Qwen3-8B",
      owner: "Qwen",
      scope: "repo",
      action: "update",
      headSha: "a",
      receivedAt: 1_000,
    };
    await t.mutation(internal.webhooks.receive, first);
    expect(await t.mutation(internal.webhooks.receive, {
      ...first,
      dedupeKey: "stable:repo:delete:b",
      repoName: "Qwen/Qwen3-Renamed-8B",
      action: "delete",
      headSha: "b",
      receivedAt: 15_000,
    })).toMatchObject({ status: "coalesced" });
    expect(await t.mutation(internal.webhooks.receive, { ...first, dedupeKey: "other", owner: "unknown", repoName: "unknown/model" })).toMatchObject({ status: "unmonitored" });
    const events = await t.run(async (ctx) => await ctx.db.query("webhookEvents").collect());
    expect(events).toHaveLength(2);
    expect(events.find((event) => event.status === "pending")).toMatchObject({
      repoName: "Qwen/Qwen3-Renamed-8B",
      action: "delete",
      headSha: "b",
      receivedAt: 15_000,
    });

    // The window is 30 seconds, measured from the newest event of the burst.
    expect(await t.mutation(internal.webhooks.receive, { ...first, dedupeKey: "stable:repo:update:c", headSha: "c", receivedAt: 44_999 }))
      .toMatchObject({ status: "coalesced" });
    expect(await t.mutation(internal.webhooks.receive, { ...first, dedupeKey: "stable:repo:update:d", headSha: "d", receivedAt: 74_999 }))
      .toMatchObject({ status: "accepted" });
  });

  it("schedules one run before processing and a second bounded run after processing starts", async () => {
    vi.useFakeTimers();
    try {
      const t = await monitoredTest();
      const first = {
        dedupeKey: "race:a", repoId: "race", repoName: "Qwen/model", owner: "Qwen",
        scope: "repo", action: "update", headSha: "a", receivedAt: 1_000,
      };
      const accepted = await t.mutation(internal.webhooks.receive, first);
      if (accepted.status !== "accepted") throw new Error("Expected accepted event");
      expect(await t.mutation(internal.webhooks.receive, {
        ...first, dedupeKey: "race:b", headSha: "b", receivedAt: 2_000,
      })).toMatchObject({ status: "coalesced" });
      const scheduled = () => t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      expect(await scheduled()).toHaveLength(1);
      expect((await scheduled())[0].scheduledTime - Date.now()).toBeCloseTo(30_000, 0);
      await t.mutation(internal.sync.startWebhookProcessing, { eventId: accepted.eventId });
      const next = await t.mutation(internal.webhooks.receive, {
        ...first, dedupeKey: "race:c", headSha: "c", receivedAt: 3_000,
      });
      expect(next.status).toBe("accepted");
      expect(await t.mutation(internal.webhooks.receive, {
        ...first, dedupeKey: "race:d", headSha: "d", receivedAt: 4_000,
      })).toMatchObject({ status: "coalesced" });
      expect(await scheduled()).toHaveLength(2);
      const runId = await t.mutation(internal.sync.startWebhookRun, { owner: "Qwen", now: 5_000 });
      await t.mutation(internal.sync.scheduleWebhookRetry, {
        eventId: accepted.eventId, runId, attempt: 0, error: "Temporary failure", delayMs: 30_000, now: 5_000,
      });
      expect(await t.run((ctx) => ctx.db.get(accepted.eventId)))
        .toMatchObject({ processingStartedAt: expect.any(Number), nextRetryAt: 35_000, headSha: "b" });
      expect(await t.mutation(internal.sync.startWebhookProcessing, { eventId: accepted.eventId }))
        .toMatchObject({ status: "pending" });
      await t.mutation(internal.sync.completeUnchangedWebhook, {
        eventId: accepted.eventId, runId, now: 6_000,
      });
      const events = await t.run((ctx) => ctx.db.query("webhookEvents").collect());
      expect(events.find((event) => event._id === accepted.eventId)).toMatchObject({ status: "processed", headSha: "b" });
      expect(events.filter((event) => event.status === "pending")).toEqual([
        expect.objectContaining({ headSha: "d", receivedAt: 4_000 }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains a delete tombstone and removes only the unavailable artifact", async () => {
    const t = await monitoredTest();
    const removedRepo = await seedPublishedQwen(t);
    expect(await t.mutation(internal.sync.removeRepository, {
      repoName: removedRepo,
      explicit: true,
      now: 2,
    })).toEqual({ removed: true });
    const state = await t.run(async (ctx) => ({
      source: await ctx.db.query("sourceRepositories").first(),
      entry: await ctx.db.query("catalogEntries").first(),
    }));
    expect(state.source).toMatchObject({ status: "missing", missingCount: 3 });
    expect((state.entry!.payload as { artifacts: Array<{ repo: string }> }).artifacts).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ repo: removedRepo })]),
    );
    await expectCatalogSummariesConsistent(t);
  });

  it("removes a repository only after its third consecutive audit miss", async () => {
    const t = await monitoredTest();
    const removedRepo = await seedPublishedQwen(t);
    const miss = (now: number) => t.mutation(internal.sync.removeRepository, { repoName: removedRepo, explicit: false, now });
    const state = () => t.run(async (ctx) => ({
      source: (await ctx.db.query("sourceRepositories").first())!,
      repos: (await ctx.db.query("catalogEntries").first())!.payload.artifacts.map((artifact) => artifact.repo),
    }));

    for (const missingCount of [1, 2]) {
      expect(await miss(1 + missingCount)).toEqual({ removed: false });
      expect(await state()).toMatchObject({ source: { status: "published", missingCount }, repos: expect.arrayContaining([removedRepo]) });
    }
    expect(await miss(4)).toEqual({ removed: true });
    const removed = await state();
    expect(removed.source).toMatchObject({ status: "missing", missingCount: 3 });
    expect(removed.repos).not.toContain(removedRepo);
    await expectCatalogSummariesConsistent(t);
  });

  it("settles a delete for a repository that was never ingested", async () => {
    const t = await monitoredTest();
    const eventId = await t.run((ctx) => ctx.db.insert("webhookEvents", {
      dedupeKey: "gone:repo:delete:sha",
      repoId: "gone",
      repoName: "Qwen/never-ingested",
      owner: "Qwen",
      scope: "repo",
      action: "delete",
      status: "pending",
      receivedAt: 1,
    }));
    expect(await t.mutation(internal.sync.removeRepository, {
      repoName: "Qwen/never-ingested",
      explicit: true,
      now: 2,
      eventId,
    })).toEqual({ removed: false });
    expect(await t.run((ctx) => ctx.db.get(eventId))).toMatchObject({ status: "processed", processedAt: 2 });
  });

  it("re-schedules stalled webhook events and fails ones that keep stalling", async () => {
    // Fake timers keep the re-scheduled processing action from calling Hugging Face.
    vi.useFakeTimers();
    vi.setSystemTime(10 * 60 * 60_000);
    try {
      const t = await monitoredTest();
      const now = Date.now();
      const insert = (repoName: string, extra: { receivedAt: number; recoveryAttempts?: number; nextRetryAt?: number; processingStartedAt?: number }) =>
        t.run((ctx) => ctx.db.insert("webhookEvents", {
          dedupeKey: `${repoName}:delete`,
          repoId: repoName,
          repoName,
          owner: "Qwen",
          scope: "repo",
          action: "delete",
          status: "pending",
          ...extra,
        }));
      const ids = [
        await insert("Qwen/stalled", { receivedAt: now - 60 * 60_000, processingStartedAt: now - 59 * 60_000 }),
        await insert("Qwen/exhausted", { receivedAt: now - 60 * 60_000, recoveryAttempts: 3 }),
        await insert("Qwen/awaiting-retry", { receivedAt: now - 60 * 60_000, nextRetryAt: now + 60_000 }),
        await insert("Qwen/recent", { receivedAt: now - 60_000 }),
        await insert("Qwen/last-recovery", { receivedAt: now - 60 * 60_000, recoveryAttempts: 2 }),
      ];
      expect(await t.mutation(internal.sync.recoverStalledWebhooks, {})).toEqual({ rescheduled: 2, failed: 1 });
      const events = await t.run((ctx) => Promise.all(ids.map((id) => ctx.db.get(id))));
      expect(events[0]?.processingStartedAt).toBe(now - 59 * 60_000);
      expect(events.map((event) => [event?.status, event?.recoveryAttempts])).toEqual([
        ["pending", 1],
        ["failed", 3],
        ["pending", undefined],
        ["pending", undefined],
        // The third recovery is the last; the event fails only if it stalls again.
        ["pending", 3],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reapplies a typed model introduction after automatic metadata", async () => {
    const t = await monitoredTest();
    const entry = QWEN_ENTRY;
    const payload = publishableEntry(entry);
    const runId = await t.run(async (ctx) => {
      const familyId = await ctx.db.insert("modelFamilies", {
        slug: entry.family.id,
        name: entry.family.name,
        vendor: entry.family.vendor,
        summary: entry.family.tags,
        modalities: [],
        tags: [],
      });
      const releaseId = await ctx.db.insert("modelReleases", {
        familyId,
        slug: entry.release.id,
        name: entry.release.name,
      });
      const sizeId = await ctx.db.insert("modelSizes", {
        releaseId,
        slug: entry.slug,
        label: entry.size.label,
        parameterCountB: entry.size.paramsB,
      });
      const variantId = await ctx.db.insert("modelVariants", {
        sizeId,
        slug: "instruct",
        name: "Instruct",
        variantKind: "instruct",
      });
      await ctx.db.insert("artifacts", {
        variantId,
        huggingFaceRepo: "Qwen/Qwen3-8B",
        format: "BF16",
        uploaderKind: "official",
        runtimeSupport: [],
        available: true,
        confidence: "verified",
      });
      await ctx.db.insert("catalogEntries", {
        slug: entry.slug,
        familyId: entry.family.id,
        releaseId: entry.release.id,
        sizeLabel: entry.size.label,
        sourceRepos: entry.artifacts.map((artifact) => artifact.repo),
        updatedAt: entry.timestamp,
        payload,
        publishedAt: 1,
        sourceRevision: "seed",
      });
      await ctx.db.insert("modelIntroductions", {
        slug: entry.slug,
        heading: "Protected introduction",
        summary: "Typed catalog introduction",
        paragraphs: ["Source-attributed content."],
        highlights: [],
        sourceLabel: "Official model card",
        sourceUrl: "https://huggingface.co/Qwen/Qwen3-8B",
        updatedAt: 1,
      });
      return await ctx.db.insert("syncRuns", {
        kind: "webhook",
        status: "running",
        startedAt: 1,
        discovered: 1,
        changed: 0,
        published: 0,
        skipped: 0,
        failed: 0,
        retries: 0,
      });
    });
    const raw = {
      id: "Qwen/Qwen3-8B",
      author: "Qwen",
      sha: "new-sha",
      lastModified: "2026-07-20T00:00:00Z",
      pipeline_tag: "text-generation",
      tags: ["license:apache-2.0"],
      siblings: [{ rfilename: "model.safetensors" }],
      safetensors: { parameters: { BF16: 8_000_000_000 } },
      cardData: { license: "apache-2.0" },
      config: { max_position_embeddings: 32768 },
    };
    const classification = compactClassification(classifyHuggingFaceRepo(raw, {
      owner: "Qwen",
      role: "creator",
      familyIds: ["qwen"],
    }));
    const outcome = await t.mutation(internal.sync.applyRepoResult, {
      classification,
      sourceOwner: "Qwen",
      repoKey: "stable-qwen-8b",
      runId,
      now: 2,
    });
    expect(outcome).toMatchObject({ status: "published", resolution: "direct" });
    const published = await t.query(api.catalog.getBySlug, { slug: entry.slug });
    expect(published).toMatchObject({ introduction: { heading: "Protected introduction" } });
    await expectCatalogSummariesConsistent(t);
  });

  it.each([true, false])("preserves shared-repository variants and stable replays (source dates: %s)", async (hasDates) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-01"));
    const t = convexTest(schema, modules);
    const entry = MINIMAX_H3_ENTRY;
    const payload = publishableEntry(entry);
    const runId = await t.run(async (ctx) => {
      await ctx.db.insert("monitoredSources", {
        owner: "MiniMaxAI",
        ownerKey: "minimaxai",
        displayName: "MiniMax",
        role: "creator",
        enabled: true,
        familyIds: ["minimax"],
      });
      await ctx.db.insert("sourceRepositories", {
        repoId: "MiniMaxAI/MiniMax-H3",
        repoName: "MiniMaxAI/MiniMax-H3",
        owner: "MiniMaxAI",
        private: false,
        gated: false,
        disabled: false,
        status: "skipped",
        skipReason: "pipeline category is not recognized",
        missingCount: 0,
        lastSeenAt: 1,
      });
      await ctx.db.insert("catalogEntries", {
        slug: entry.slug,
        familyId: entry.family.id,
        releaseId: entry.release.id,
        sizeLabel: entry.size.label,
        sourceRepos: payload.artifacts.map((artifact) => artifact.repo),
        updatedAt: entry.timestamp,
        payload,
        publishedAt: 1,
        sourceRevision: "seed",
      });
      return await ctx.db.insert("syncRuns", {
        kind: "webhook",
        status: "running",
        startedAt: 1,
        discovered: 1,
        changed: 0,
        published: 0,
        skipped: 0,
        failed: 0,
        retries: 0,
      });
    });
    const classification = compactClassification(classifyHuggingFaceRepo({
      id: "MiniMaxAI/MiniMax-H3",
      author: "MiniMaxAI",
      sha: "h3-sha",
      ...(hasDates ? {
        createdAt: "2026-07-28T00:00:00.000Z",
        lastModified: "2026-08-03T00:00:00.000Z",
      } : {}),
      pipeline_tag: "image-text-to-video",
      tags: ["video-generation"],
      siblings: [{ rfilename: "FL2VA/model.safetensors" }],
      cardData: {},
      config: {},
    }, {
      owner: "MiniMaxAI",
      role: "creator",
      familyIds: ["minimax"],
    }));
    expect(classification.status).toBe("publishable");
    expect(await t.mutation(internal.sync.applyRepoResult, {
      classification,
      sourceOwner: "MiniMaxAI",
      repoKey: "MiniMaxAI/MiniMax-H3",
      runId,
      now: 2,
    })).toMatchObject({ status: "published", resolution: "family_scan", changed: true });

    const state = await t.run(async (ctx) => ({
      entry: await ctx.db.query("catalogEntries").first(),
      source: await ctx.db.query("sourceRepositories").first(),
    }));
    expect((state.entry!.payload as { artifacts: Array<{ variant: string }> }).artifacts.map(
      (artifact) => artifact.variant,
    )).toEqual(["FL2VA", "Ref2VA"]);
    expect(state.source?.status).toBe("published");
    expect(state.source?.skipReason).toBeUndefined();

    const secondRunId = await t.run(async (ctx) => await ctx.db.insert("syncRuns", {
      kind: "webhook",
      status: "running",
      startedAt: 3,
      discovered: 1,
      changed: 0,
      published: 0,
      skipped: 0,
      failed: 0,
      retries: 0,
    }));
    clock.mockReturnValue(Date.parse("2026-11-01"));
    const replayOutcome = await t.mutation(internal.sync.applyRepoResult, {
      classification,
      sourceOwner: "MiniMaxAI",
      repoKey: "MiniMaxAI/MiniMax-H3",
      runId: secondRunId,
      now: 3,
    });
    expect(replayOutcome).toMatchObject({ status: "published", changed: false });
    const unchangedEntry = await t.run(async (ctx) => await ctx.db.query("catalogEntries").first());
    expect(unchangedEntry?.publishedAt).toBe(2);
    expect(unchangedEntry?.payload).toEqual(state.entry?.payload);
    await expectCatalogSummariesConsistent(t);
  });

  it("uses the newest weight commit rather than a newer description commit", async () => {
    const t = await monitoredTest();
    const entry = QWEN_ENTRY;
    const baseline = Date.parse("2026-01-01T00:00:00.000Z");
    const weightUpdate = Date.parse("2026-07-21T17:02:54.000Z");
    const newerQuantUpdate = Date.parse("2026-08-01T00:00:00.000Z");
    const payload = {
      ...publishableEntry(entry),
      effectiveDate: "2026-01-01",
      dateLabel: "2026-01-01",
      timestamp: baseline,
      artifacts: publishableEntry(entry).artifacts.map((artifact, index) => ({
        ...artifact,
        lastUpdatedAt: index === 0 ? baseline : newerQuantUpdate,
      })),
    };
    expect(payload.artifacts.length).toBeGreaterThan(1);
    const runId = await t.run(async (ctx) => {
      await ctx.db.insert("catalogEntries", {
        slug: entry.slug,
        familyId: entry.family.id,
        releaseId: entry.release.id,
        sizeLabel: entry.size.label,
        sourceRepos: payload.artifacts.map((artifact) => artifact.repo),
        updatedAt: baseline,
        payload,
        publishedAt: baseline,
        sourceRevision: "seed",
      });
      return await ctx.db.insert("syncRuns", {
        kind: "webhook",
        status: "running",
        startedAt: baseline,
        discovered: 1,
        changed: 0,
        published: 0,
        skipped: 0,
        failed: 0,
        retries: 0,
      });
    });
    const classification = compactClassification(classifyHuggingFaceRepo(qwenRepo(), qwenRule));
    expect(await t.mutation(internal.sync.applyRepoResult, {
      classification,
      sourceOwner: "Qwen",
      repoKey: "stable-qwen-8b",
      runId,
      now: Date.parse("2026-07-31T12:05:00.000Z"),
    })).toMatchObject({ status: "published" });

    const state = await t.run(async (ctx) => ({
      entry: await ctx.db.query("catalogEntries").first(),
      source: await ctx.db.query("sourceRepositories").first(),
    }));
    expect(state.entry).toMatchObject({ updatedAt: weightUpdate });
    expect(state.entry?.payload).toMatchObject({
      dateLabel: "2026-07-21",
      timestamp: weightUpdate,
    });
    expect(state.source).toMatchObject({
      lastModifiedAt: Date.parse("2026-07-31T12:00:00.000Z"),
      weightsLastModifiedAt: weightUpdate,
      weightManifestHash: "manifest-v1",
      weightCommitSha: "weights-sha",
    });
    await expectCatalogSummariesConsistent(t);
  });

  it("records one material change per kind of public change and none for a documentation-only commit", async () => {
    const t = await monitoredTest();
    const slug = QWEN_ENTRY.slug;
    let known = 0;
    const ingest = async (overrides: Record<string, unknown>, now: number) => {
      const classification = compactClassification(classifyHuggingFaceRepo(qwenRepo(overrides), qwenRule));
      const runId = await t.mutation(internal.sync.startWebhookRun, { owner: "Qwen", now });
      const outcome = await t.mutation(internal.sync.applyRepoResult, { classification, sourceOwner: "Qwen", runId, now });
      const rows = await t.run((ctx) => ctx.db.query("materialChanges").collect());
      const added = rows.slice(known).map((row) => [row.type, row.dedupeKey]);
      known = rows.length;
      return { outcome, added };
    };

    expect(await ingest({}, 10)).toEqual({
      outcome: { status: "published", slug, resolution: "new", changed: true },
      added: [["model_published", `${slug}:model_published:Qwen/Qwen3-8B:description-sha`]],
    });
    expect((await ingest({ id: "Qwen/Qwen3-8B-FP8", sha: "fp8-sha" }, 20)).added)
      .toEqual([["artifact_published", `${slug}:artifact_published:Qwen/Qwen3-8B-FP8:fp8-sha`]]);

    const newWeights = { sha: "weights-v2", _akashicWeightManifestHash: "manifest-v2", _akashicWeightsLastModified: "2026-08-02T00:00:00.000Z" };
    expect((await ingest(newWeights, 30)).added)
      .toEqual([["weights_updated", `${slug}:weights_updated:Qwen/Qwen3-8B:manifest-v2`]]);
    expect((await ingest({ ...newWeights, sha: "gated-sha", gated: true }, 40)).added)
      .toEqual([["license_or_access_changed", `${slug}:license_or_access_changed:Qwen/Qwen3-8B:gated-sha`]]);

    // A later commit that leaves the weight manifest and its date alone is not a public change.
    expect(await ingest({ ...newWeights, gated: true, sha: "readme-sha", lastModified: "2026-09-01T00:00:00.000Z" }, 50))
      .toMatchObject({ outcome: { status: "published", changed: false }, added: [] });

    // Other public metadata still reaches the entry and its list summary.
    expect((await ingest({ ...newWeights, gated: true, sha: "config-sha", config: { max_position_embeddings: 65_536 } }, 60)).outcome)
      .toMatchObject({ status: "published", changed: true });
    await expectCatalogSummariesConsistent(t);
  });

  it("does not publish a provider artifact whose base model is not in the catalog", async () => {
    const t = convexTest(schema, modules);
    const provider = { owner: "nvidia", role: "artifact_provider" as const, familyIds: ["qwen"] };
    await t.run((ctx) => ctx.db.insert("monitoredSources", { ...provider, ownerKey: "nvidia", displayName: "NVIDIA", enabled: true }));
    const classification = compactClassification(classifyHuggingFaceRepo(
      qwenRepo({ id: "nvidia/Qwen3-8B-NVFP4", author: "nvidia", cardData: { base_model: "Qwen/Qwen3-8B" } }),
      provider,
    ));
    expect(classification.status).toBe("publishable");
    const runId = await t.mutation(internal.sync.startWebhookRun, { owner: "nvidia", now: 1 });

    expect(await t.mutation(internal.sync.applyRepoResult, { classification, sourceOwner: "nvidia", runId, now: 2 }))
      .toEqual({ status: "skipped", reason: "unresolved catalog identity" });
    const state = await t.run(async (ctx) => ({
      source: await ctx.db.query("sourceRepositories").first(),
      entries: await ctx.db.query("catalogEntries").collect(),
      run: await ctx.db.get(runId),
    }));
    expect(state.source).toMatchObject({
      repoName: "nvidia/Qwen3-8B-NVFP4",
      status: "skipped",
      skipReason: "structured metadata could not resolve a catalog family or base model",
    });
    expect(state.entries).toEqual([]);
    expect(state.run).toMatchObject({ skipped: 1, published: 0 });
  });

  it("records health alerts only on state transitions", async () => {
    const t = convexTest(schema, modules);
    const staleCheck = {
      checks: [{ kind: "catalog_stale" as const, stale: true, message: "stale" }],
      now: 100,
    };
    expect(await t.mutation(internal.health.recordHealth, staleCheck)).toEqual({
      activated: [{ kind: "catalog_stale", message: "stale" }],
      resolved: [],
    });
    // Until the notification is acknowledged, the transition is reported again.
    expect(await t.mutation(internal.health.recordHealth, { ...staleCheck, now: 150 })).toEqual({
      activated: [{ kind: "catalog_stale", message: "stale" }],
      resolved: [],
    });
    // An acknowledgement for the opposite state belongs to an older transition.
    await t.mutation(internal.health.markDelivered, { kind: "catalog_stale", active: false });
    expect((await t.run((ctx) => ctx.db.query("catalogHealthAlerts").first()))?.deliveryPending).toBe(true);
    await t.mutation(internal.health.markDelivered, { kind: "catalog_stale", active: true });
    expect(await t.mutation(internal.health.recordHealth, { ...staleCheck, now: 200 })).toEqual({
      activated: [],
      resolved: [],
    });
    expect(await t.mutation(internal.health.recordHealth, {
      checks: [{ kind: "catalog_stale", stale: false, message: "healthy" }],
      now: 300,
    })).toEqual({
      activated: [],
      resolved: [{ kind: "catalog_stale", message: "healthy" }],
    });
  });
});
