/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { modelEntry, artifact } from "../test/catalogFixture";
import { expectCatalogSummariesConsistent } from "../test/catalogInvariants";
import { publishableEntry } from "../src/lib/atlas/published";
import { buildsFromFiles } from "../src/lib/atlas/artifactBuilds";
import { insertCatalogEntry } from "./catalogSnapshot";
import { upsertMaterialChange } from "./intelligence";
import { classifyHuggingFaceRepo, compactClassification } from "../src/lib/atlas/huggingface";
const modules = import.meta.glob("./**/*.*s");

it("repairs a stale normalized regular-to-Flash link and remains idempotent on reingestion", async () => {
  const t = convexTest(schema, modules);
  const flash = publishableEntry(modelEntry({ slug: "glm-glm-5-3-flash-321b", familyId: "glm", familyName: "GLM",
    releaseName: "GLM 5.3 Flash", releaseId: "glm-5-3-flash", sizeLabel: "321B", paramsB: 321,
    repo: "zai-org/GLM-5.3-Flash", artifacts: [artifact("zai-org/GLM-5.3-Flash"), artifact("zai-org/GLM-5.3")] }));
  const repos = flash.artifacts.map((a) => a.repo);
  await t.run(async (ctx) => {
    await ctx.db.insert("monitoredSources", { owner: "zai-org", ownerKey: "zai-org", displayName: "Z.ai", role: "creator", enabled: true, familyIds: ["glm"] });
    const familyId = await ctx.db.insert("modelFamilies", { slug: "glm", name: "GLM", vendor: "Z.ai", summary: "", modalities: [], tags: [] });
    const releaseId = await ctx.db.insert("modelReleases", { familyId, slug: flash.release.id, name: flash.release.name });
    const sizeId = await ctx.db.insert("modelSizes", { releaseId, slug: flash.slug, label: "321B", parameterCountB: 321 });
    const variantId = await ctx.db.insert("modelVariants", { sizeId, slug: "instruct", name: "Instruct", variantKind: "instruct" });
    await ctx.db.insert("artifacts", { variantId, huggingFaceRepo: "zai-org/GLM-5.3", format: "FP8", uploaderKind: "official", runtimeSupport: [], available: true, confidence: "verified" });
    await ctx.db.insert("catalogEntries", { slug: flash.slug, familyId: "glm", releaseId: flash.release.id, sizeLabel: "321B", sourceRepos: flash.artifacts.map((a) => a.repo), updatedAt: 1, payload: flash, publishedAt: 1, sourceRevision: "old" });
  });
  // Evidence recorded against the Flash model, one item per linked repository.
  for (const repo of repos) {
    await t.run((ctx) => upsertMaterialChange(ctx, { dedupeKey: `flash:${repo}`, modelSlug: flash.slug, modelName: flash.name,
      type: "artifact_published", occurredAt: 1, title: "Artifact added", summary: "Added.", sourceLabel: "Hugging Face",
      sourceUrls: [`https://huggingface.co/${repo}`] }, 1));
    await t.mutation(internal.intelligence.upsertRunReport, { reportId: `report:${repo}`, modelSlug: flash.slug, artifactRepo: repo,
      hardwareProfile: "DGX Spark (GB10)", runtime: "vLLM", runtimeVersion: "0.17.0", verificationStatus: "measured", testedAt: 1,
      notes: "Measured.", published: true, now: 1 });
  }
  const classification = compactClassification(classifyHuggingFaceRepo({ id: "zai-org/GLM-5.3", author: "zai-org", sha: "new",
    pipeline_tag: "text-generation", siblings: [{ rfilename: "model.safetensors" }], safetensors: { parameters: { BF16: 753e9 } },
    cardData: { license: "mit" } }, { owner: "zai-org", role: "creator", familyIds: ["glm"] }));
  for (const now of [2, 3]) {
    const runId = await t.mutation(internal.sync.startWebhookRun, { owner: "zai-org", now });
    const result = await t.mutation(internal.sync.applyRepoResult, { classification, sourceOwner: "zai-org", runId, now });
    expect(result).toMatchObject({ status: "published", slug: "glm-glm-5-3-753b" });
    const remaining = await t.query(api.catalog.getBySlug, { slug: flash.slug });
    expect(remaining!.artifacts.map((a) => a.repo)).toEqual(["zai-org/GLM-5.3-Flash"]);
    // The Flash page stops showing evidence that belongs to the moved artifact.
    expect(remaining!.materialChanges!.map((item) => item.sourceUrls)).toEqual([["https://huggingface.co/zai-org/GLM-5.3-Flash"]]);
    expect(remaining!.runReports!.map((item) => item.artifactRepo)).toEqual(["zai-org/GLM-5.3-Flash"]);
    const regular = await t.query(api.catalog.getBySlug, { slug: "glm-glm-5-3-753b" });
    expect(regular!.artifacts.map((a) => a.repo)).toEqual(["zai-org/GLM-5.3"]);
  }
  const normalized = await t.run(async (ctx) => ctx.db.query("artifacts").withIndex("by_repo", (q) => q.eq("huggingFaceRepo", "zai-org/GLM-5.3")).take(20));
  expect(normalized.filter((a) => a.available)).toHaveLength(1);
  expect(normalized.filter((a) => !a.available)[0].confidence).toBe("needs_review");

  // The durable records behind that evidence are kept under the model they were recorded for.
  const stored = await t.run(async (ctx) => ({
    changes: await ctx.db.query("materialChanges").withIndex("by_model_and_occurred_at", (q) => q.eq("modelSlug", flash.slug)).collect(),
    reports: await ctx.db.query("runReports").withIndex("by_model_and_published", (q) => q.eq("modelSlug", flash.slug)).collect(),
  }));
  expect(stored.changes.map((row) => row.sourceUrls[0])).toEqual(repos.map((repo) => `https://huggingface.co/${repo}`));
  expect(stored.reports.map((row) => row.artifactRepo)).toEqual(repos);

  // Exact-file manifests are stored even when the public entry itself does not change.
  if (classification.status !== "publishable") throw new Error(classification.reason);
  const revision = "a".repeat(40);
  const withManifest = { ...classification, parsed: { ...classification.parsed,
    repo: { ...classification.parsed.repo, sha: revision },
    builds: buildsFromFiles("zai-org/GLM-5.3", revision, [{ path: "model.safetensors", bytes: 10 }], [], { format: "BF16" }) } };
  const runId = await t.mutation(internal.sync.startWebhookRun, { owner: "zai-org", now: 4 });
  expect(await t.mutation(internal.sync.applyRepoResult, { classification: withManifest, sourceOwner: "zai-org", runId, now: 4 }))
    .toMatchObject({ status: "published", changed: false });
  expect(await t.run((ctx) => ctx.db.query("artifactBuilds").collect()))
    .toMatchObject([{ repo: "zai-org/GLM-5.3", revision, label: "model.safetensors", modelSlug: "glm-glm-5-3-753b" }]);
  await expectCatalogSummariesConsistent(t);
});

it("refuses to move a model's only artifact into another model", async () => {
  const t = convexTest(schema, modules);
  const model = (slug: string, repo: string) => publishableEntry(modelEntry({ slug, repo, familyId: "glm", familyName: "GLM",
    releaseName: "GLM 5.3", releaseId: "glm-5-3", sizeLabel: "753B", paramsB: 753 }));
  const stray = model("glm-glm-5-3-gguf-753b", "unsloth/GLM-5.3-GGUF");
  await t.run(async (ctx) => {
    await ctx.db.insert("monitoredSources", { owner: "unsloth", ownerKey: "unsloth", displayName: "Unsloth", role: "artifact_provider", enabled: true, familyIds: ["glm"] });
    const familyId = await ctx.db.insert("modelFamilies", { slug: "glm", name: "GLM", vendor: "Z.ai", summary: "", modalities: [], tags: [] });
    for (const payload of [stray, model("glm-glm-5-3-753b", "zai-org/GLM-5.3")]) {
      const repo = payload.artifacts[0].repo;
      const releaseId = await ctx.db.insert("modelReleases", { familyId, slug: payload.slug, name: payload.release.name });
      const sizeId = await ctx.db.insert("modelSizes", { releaseId, slug: payload.slug, label: "753B", parameterCountB: 753 });
      const variantId = await ctx.db.insert("modelVariants", { sizeId, slug: "instruct", name: "Instruct", variantKind: "instruct" });
      await ctx.db.insert("artifacts", { variantId, huggingFaceRepo: repo, format: "BF16", uploaderKind: "official", runtimeSupport: [], available: true, confidence: "verified" });
      await ctx.db.insert("catalogEntries", { slug: payload.slug, familyId: "glm", releaseId: payload.release.id, sizeLabel: "753B", sourceRepos: [repo], updatedAt: 1, payload, publishedAt: 1, sourceRevision: "old" });
    }
  });
  const classification = compactClassification(classifyHuggingFaceRepo({ id: "unsloth/GLM-5.3-GGUF", author: "unsloth", sha: "new",
    pipeline_tag: "text-generation", siblings: [{ rfilename: "GLM-5.3-Q4_K_M.gguf" }], cardData: { base_model: "zai-org/GLM-5.3" } },
    { owner: "unsloth", role: "artifact_provider", familyIds: ["glm"] }));
  expect(classification.status).toBe("publishable");
  const runId = await t.mutation(internal.sync.startWebhookRun, { owner: "unsloth", now: 2 });

  await expect(t.mutation(internal.sync.applyRepoResult, { classification, sourceOwner: "unsloth", runId, now: 2 }))
    .rejects.toThrow("Cannot automatically move the last artifact");
  expect((await t.query(api.catalog.getBySlug, { slug: stray.slug }))!.artifacts.map((a) => a.repo)).toEqual(["unsloth/GLM-5.3-GGUF"]);
});

it("merges both Inkling formats, preserves related data and is idempotent", async () => {
  const t = convexTest(schema, modules);
  const slugs = ["inkling-inkling-2-small-383b", "inkling-inkling-2-small-612b"];
  await t.run(async ctx => {
    const familyId = await ctx.db.insert("modelFamilies", { slug: "inkling", name: "Inkling", vendor: "Thinking Machines Lab", summary: "", modalities: [], tags: [] });
    const releaseId = await ctx.db.insert("modelReleases", { familyId, slug: "inkling-2-small", name: "Inkling 2 Small" });
    for (const [index, slug] of slugs.entries()) {
      const repo = `thinkingmachines/Inkling-2-Small${index ? "-MXFP8" : ""}`;
      const payload = publishableEntry(modelEntry({ slug, familyId: "inkling", familyName: "Inkling", releaseName: "Inkling 2 Small",
        releaseId: "inkling-2-small", sizeLabel: index ? "612B" : "383B", paramsB: index ? 612 : 383, repo }));
      await insertCatalogEntry(ctx, { slug, familyId: "inkling", releaseId: payload.release.id, sizeLabel: payload.size.label,
        sourceRepos: [repo], updatedAt: 1, payload, publishedAt: 1, sourceRevision: "old" });
      const sizeId = await ctx.db.insert("modelSizes", { releaseId, slug, label: payload.size.label, parameterCountB: payload.size.paramsB });
      const variantId = await ctx.db.insert("modelVariants", { sizeId, slug: "instruct", name: "Instruct", variantKind: "instruct" });
      await ctx.db.insert("artifacts", { variantId, huggingFaceRepo: repo, format: "MXFP8", uploaderKind: "official", runtimeSupport: [], available: true, confidence: "verified" });
      await ctx.db.insert("artifactBuilds", { key: repo, repo, revision: "old", modelSlug: slug, observedAt: 1,
        label: repo, container: "safetensors", files: [], bytes: 100, complete: true, quantization: "NVFP4", mtp: "unknown", baseModels: [], sourceUrl: `https://huggingface.co/${repo}` });
    }
  });
  expect(await t.mutation(internal.catalogRepairs.mergeInklingSmall, {})).toMatchObject({ changed: true });
  const merged = await t.query(api.catalog.getBySlug, { slug: slugs[0] });
  expect(merged).toMatchObject({ name: "Inkling 2 Small 594B", size: { paramsB: 594, activeParamsB: 17 }, quantizations: ["NVFP4", "MXFP8"] });
  expect(merged!.artifacts).toHaveLength(2);
  expect(await t.run(async ctx => (await ctx.db.query("artifactBuilds").take(10)).map(b => b.modelSlug))).toEqual([slugs[0], slugs[0]]);
  expect(await t.query(api.catalog.getBySlug, { slug: slugs[1] })).toBeNull();
  await t.run(async ctx => {
    const size = await ctx.db.query("modelSizes").withIndex("by_slug", q => q.eq("slug", slugs[0])).unique();
    const variants = await ctx.db.query("modelVariants").withIndex("by_size", q => q.eq("sizeId", size!._id)).take(10);
    expect(variants).toHaveLength(1);
    const artifacts = await ctx.db.query("artifacts").withIndex("by_variant", q => q.eq("variantId", variants[0]._id)).take(10);
    expect(artifacts).toHaveLength(2);
  });
  expect(await t.mutation(internal.catalogRepairs.mergeInklingSmall, {})).toMatchObject({ changed: false });
  await expectCatalogSummariesConsistent(t);
});
