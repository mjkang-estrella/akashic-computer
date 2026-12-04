/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { publishableEntry } from "../src/lib/atlas/published";
import { QWEN_ENTRY } from "../test/catalogFixture";
import { expectCatalogSummariesConsistent } from "../test/catalogInvariants";

const modules = import.meta.glob("./**/*.*s");

async function catalogFixture() {
  const t = convexTest(schema, modules);
  const entry = QWEN_ENTRY;
  await t.run(async (ctx) => {
    await ctx.db.insert("catalogState", {
      key: "public",
      revision: "seed",
      syncedAt: 1,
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
  return { t, entry };
}

function vllmRecipe(entry: typeof QWEN_ENTRY) {
  const repo = entry.artifacts[0].repo;
  return {
    provider: "vllm" as const,
    runtime: "vLLM",
    upstreamId: repo,
    title: `${entry.name} recipe`,
    publisher: entry.family.vendor,
    description: "Versioned upstream deployment reference.",
    recipeUrl: `https://recipes.vllm.ai/${repo}`,
    sourceUrl: "https://github.com/vllm-project/recipes/tree/abc123",
    sourceSha: "abc123",
    contentHash: "semantic-hash",
    tasks: ["text-generation"],
    features: ["tool_calling"],
    hardware: [{ id: "dgx_spark_gb10", label: "DGX Spark (GB10)", status: "verified" as const }],
    variants: [{ key: "default", modelId: repo, precision: "BF16" }],
    artifactRepos: [repo],
  };
}

/** One complete vLLM recipe synchronization that found this recipe as new. */
async function syncNewRecipe(
  t: Awaited<ReturnType<typeof catalogFixture>>["t"],
  recipe: ReturnType<typeof vllmRecipe>,
  initialSync: boolean,
) {
  await t.mutation(internal.deploymentRecipeSync.upsertRecipeBatch, { recipes: [recipe], now: 10 });
  await t.mutation(internal.deploymentRecipeSync.beginSync, { provider: "vllm", sourceRevision: recipe.sourceSha, now: 10 });
  return await t.mutation(internal.deploymentRecipeSync.finalizeSync, {
    provider: "vllm", sourceRevision: recipe.sourceSha, recipeIds: [recipe.upstreamId],
    inserted: 1, updated: 0, initialSync, now: 10,
  });
}

function reportArgs(entry: typeof QWEN_ENTRY) {
  return {
    reportId: "report-1",
    modelSlug: entry.slug,
    artifactRepo: entry.artifacts[0].repo,
    hardwareProfile: "DGX Spark (GB10)",
    runtime: "vLLM",
    runtimeVersion: "0.17.0",
    testedContextTokens: 8_192,
    concurrency: 1,
    peakMemoryGb: 80,
    throughputTokensPerSecond: 42,
    verificationStatus: "measured" as const,
    testedAt: 100,
    notes: "Matched single-request generation workload.",
    published: true,
    now: 101,
  };
}

describe("catalog intelligence", () => {
  it("projects exact recipe matches and leaves a repeated projection unchanged", async () => {
    const { t, entry } = await catalogFixture();
    const repo = entry.artifacts[0].repo;
    const recipe = vllmRecipe(entry);

    expect(await t.mutation(internal.deploymentRecipeSync.upsertRecipeBatch, {
      recipes: [recipe],
      now: 10,
    })).toEqual({ inserted: 1, updated: 0 });
    await t.mutation(internal.deploymentRecipeSync.beginSync, {
      provider: "vllm",
      sourceRevision: "abc123",
      now: 10,
    });
    const first = await t.mutation(internal.deploymentRecipeSync.finalizeSync, {
      provider: "vllm",
      sourceRevision: "abc123",
      recipeIds: [repo],
      inserted: 1,
      updated: 0,
      initialSync: true,
      now: 10,
    });
    expect(first).toMatchObject({ matchedEntries: 1, changedEntries: 1 });
    expect((await t.query(api.catalog.getBySlug, { slug: entry.slug }))!.deploymentRecipes)
      .toHaveLength(1);

    const sglangRecipe = {
      ...recipe,
      provider: "sglang" as const,
      runtime: "SGLang",
      upstreamId: "docs/src/snippets/configs/qwen.jsx",
      title: `${entry.name} SGLang cookbook`,
      recipeUrl: "https://docs.sglang.ai/cookbook/qwen",
      sourceUrl: "https://github.com/sgl-project/sglang/blob/def456/docs/src/snippets/configs/qwen.jsx",
      sourceSha: "def456",
      contentHash: "sglang-semantic-hash",
    };
    await t.mutation(internal.deploymentRecipeSync.upsertRecipeBatch, {
      recipes: [sglangRecipe],
      now: 15,
    });
    await t.mutation(internal.deploymentRecipeSync.beginSync, {
      provider: "sglang",
      sourceRevision: "def456",
      now: 15,
    });
    const sglang = await t.mutation(internal.deploymentRecipeSync.finalizeSync, {
      provider: "sglang",
      sourceRevision: "def456",
      recipeIds: [sglangRecipe.upstreamId],
      inserted: 1,
      updated: 0,
      initialSync: true,
      now: 15,
    });
    expect(sglang).toMatchObject({ matchedEntries: 1, changedEntries: 1 });
    expect(((await t.query(api.catalog.getBySlug, { slug: entry.slug }))!.deploymentRecipes ?? [])
      .map((item) => item.provider)).toEqual(["sglang", "vllm"]);

    const second = await t.mutation(internal.deploymentRecipeSync.finalizeSync, {
      provider: "vllm",
      sourceRevision: "abc123",
      recipeIds: [repo],
      inserted: 0,
      updated: 0,
      initialSync: false,
      now: 20,
    });
    expect(second.changedEntries).toBe(0);
    expect((await t.query(api.catalog.getBySlug, { slug: entry.slug }))!.deploymentRecipes)
      .toHaveLength(2);

    // Recipe references are not run evidence: synchronizing them never creates a report.
    const stored = await t.run(async (ctx) => ({
      reports: await ctx.db.query("runReports").collect(),
      entry: await ctx.db.query("catalogEntries").first(),
    }));
    expect(stored.reports).toEqual([]);
    expect(stored.entry!.payload.runReports).toEqual(publishableEntry(entry).runReports);
    await expectCatalogSummariesConsistent(t);
  });

  it("records a recipe found after the initial sync as a material change", async () => {
    const { t, entry } = await catalogFixture();
    const recipe = vllmRecipe(entry);
    expect(await syncNewRecipe(t, recipe, false)).toMatchObject({ changedEntries: 1 });

    const changes = await t.run((ctx) => ctx.db.query("materialChanges").collect());
    expect(changes.map((change) => [change.type, change.dedupeKey])).toEqual([
      ["recipe_published", `${entry.slug}:recipe_published:vllm:${recipe.recipeUrl}:${recipe.sourceSha}`],
    ]);
    await expectCatalogSummariesConsistent(t);
  });

  it("publishes and retracts provenance-bound run reports", async () => {
    const { t, entry } = await catalogFixture();
    const args = reportArgs(entry);
    await t.mutation(internal.intelligence.upsertRunReport, args);
    expect((await t.query(api.catalog.getBySlug, { slug: entry.slug }))!.runReports)
      .toHaveLength(1);

    await t.mutation(internal.intelligence.upsertRunReport, {
      ...args,
      published: false,
      now: 102,
    });
    expect((await t.query(api.catalog.getBySlug, { slug: entry.slug }))!.runReports)
      .toHaveLength(0);
    // Retraction withdraws the public projection but keeps the operator's record.
    expect(await t.run((ctx) => ctx.db.query("runReports").collect())).toEqual([
      expect.objectContaining({ reportId: args.reportId, published: false, notes: args.notes, updatedAt: 102 }),
    ]);
    await expectCatalogSummariesConsistent(t);
  });

  it("rejects a run report that is not tied to a linked artifact and recipe revision", async () => {
    const { t, entry } = await catalogFixture();
    const recipe = vllmRecipe(entry);
    await syncNewRecipe(t, recipe, true);
    const args = { ...reportArgs(entry), recipeUpstreamId: recipe.upstreamId, recipeSourceSha: recipe.sourceSha };
    const publish = (overrides: Partial<typeof args>) =>
      t.mutation(internal.intelligence.upsertRunReport, { ...args, ...overrides });

    await expect(publish({ artifactRepo: "Qwen/Unlinked-8B" })).rejects.toThrow("Artifact Qwen/Unlinked-8B is not linked");
    await expect(publish({ recipeUpstreamId: "Qwen/Unknown-Recipe" })).rejects.toThrow("Recipe Qwen/Unknown-Recipe is not linked");
    await expect(publish({ recipeSourceSha: "def456" })).rejects.toThrow("Recipe revision does not match");
    expect(await t.run((ctx) => ctx.db.query("runReports").collect())).toEqual([]);

    await publish({});
    expect((await t.query(api.catalog.getBySlug, { slug: entry.slug }))!.runReports).toEqual([
      expect.objectContaining({ artifactRepo: args.artifactRepo, recipeUpstreamId: recipe.upstreamId, recipeSourceSha: recipe.sourceSha }),
    ]);
  });

  it("does not let operator publication overwrite a consent-based imported report", async () => {
    const { t, entry } = await catalogFixture();
    const args = reportArgs(entry);
    const imported = await t.run(async (ctx) => ctx.db.get(await ctx.db.insert("runReports", {
      schemaVersion: 2, reportId: args.reportId, modelSlug: entry.slug, artifactRepo: args.artifactRepo,
      published: true, updatedAt: 1,
    })));

    await expect(t.mutation(internal.intelligence.upsertRunReport, args)).rejects.toThrow("consent-based");
    expect(await t.run((ctx) => ctx.db.query("runReports").collect())).toEqual([imported]);
  });

  it("returns material changes newest first with a bounded public limit", async () => {
    const { t, entry } = await catalogFixture();
    await t.run(async (ctx) => {
      for (const occurredAt of [10, 30, 20]) {
        await ctx.db.insert("materialChanges", {
          dedupeKey: `${entry.slug}:${occurredAt}`,
          modelSlug: entry.slug,
          modelName: entry.name,
          type: "weights_updated",
          occurredAt,
          title: "Weights changed",
          summary: "A recognized weight manifest changed.",
          sourceLabel: "Hugging Face",
          sourceUrls: [`https://huggingface.co/${entry.artifacts[0].repo}`],
          reviewStatus: "automatic",
          createdAt: occurredAt,
        });
      }
    });
    const changes = await t.query(api.intelligence.listRecentChanges, { limit: 2 });
    expect(changes.map((change) => change.occurredAt)).toEqual([30, 20]);
  });

  it("publishes a protected model-card introduction without changing model recency", async () => {
    const { t, entry } = await catalogFixture();
    const result = await t.mutation(internal.admin.upsertModelIntroduction, {
      slug: entry.slug,
      heading: `About ${entry.name}`,
      summary: "Architecture and deployment context from the official model card.",
      paragraphs: ["This is a source-attributed, paraphrased introduction."],
      highlights: [{ label: "Architecture", value: "Mixture of experts" }],
      sourceLabel: "Official Hugging Face model card",
      sourceUrl: `https://huggingface.co/${entry.artifacts[0].repo}/blob/abc123/README.md`,
      sourceSha: "abc123",
      now: 200,
    });
    expect(result).toEqual({ slug: entry.slug, changed: true });

    const payload = await t.query(api.catalog.getBySlug, { slug: entry.slug });
    expect(payload!.introduction).toMatchObject({
      heading: `About ${entry.name}`,
      sourceSha: "abc123",
    });
    const storedEntry = await t.run(async (ctx) => await ctx.db
      .query("catalogEntries")
      .withIndex("by_slug", (q) => q.eq("slug", entry.slug))
      .unique());
    expect(storedEntry?.updatedAt).toBe(entry.timestamp);
    const introduction = await t.run(async (ctx) => await ctx.db
      .query("modelIntroductions")
      .withIndex("by_slug", (q) => q.eq("slug", entry.slug))
      .unique());
    expect(introduction).toMatchObject({ sourceSha: "abc123" });
    await expectCatalogSummariesConsistent(t);
  });
});
