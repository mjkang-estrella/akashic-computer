import { describe, expect, it } from "vitest";
import {
  parseConfigJson,
  acceptedWebhookEvent,
  classifyHuggingFaceRepo,
  estimateVram,
  normalizeHuggingFaceRepo,
  weightMetadataFromTree,
  webhookDedupeKey,
  type MonitoredSourceRule,
} from "./huggingface";

const creator: MonitoredSourceRule = {
  owner: "Qwen",
  role: "creator",
  familyIds: ["qwen"],
};

function repo(overrides: Record<string, unknown> = {}) {
  return {
    id: "Qwen/Qwen3-8B",
    author: "Qwen",
    sha: "abc123",
    pipeline_tag: "text-generation",
    tags: ["license:apache-2.0"],
    siblings: [{ rfilename: "model-00001-of-00002.safetensors" }],
    safetensors: { parameters: { BF16: 8_000_000_000 } },
    cardData: { license: "apache-2.0" },
    ...overrides,
  };
}

describe("Hugging Face repository classification", () => {
  it("includes a max-context BF16 KV cache at concurrency one in recommended VRAM", () => {
    const standard = estimateVram(8, "BF16", null, {
      num_hidden_layers: 32,
      num_attention_heads: 32,
      num_key_value_heads: 8,
      hidden_size: 4096,
      max_position_embeddings: 32_768,
    });
    expect(standard).toMatchObject({
      minVramGb: 18,
      recVramGb: 22,
      details: {
        weightGb: 18,
        kvCacheGb: 5,
        kvCacheDtype: "BF16",
        contextTokens: 32_768,
        concurrency: 1,
        cacheMethod: "standard",
      },
    });

    const mla = estimateVram(321, "FP8", 306_000_000_000, {
      text_config: {
        num_hidden_layers: 45,
        kv_lora_rank: 512,
        qk_rope_head_dim: 0,
        max_position_embeddings: 1_048_576,
        layer_types: [
          ...Array.from({ length: 34 }, () => "linear_attention"),
          ...Array.from({ length: 11 }, () => "deepseek_sparse_attention"),
        ],
      },
    });
    expect(mla).toMatchObject({
      minVramGb: 306,
      recVramGb: 318,
      details: {
        weightGb: 306,
        kvCacheGb: 12,
        contextTokens: 1_048_576,
        concurrency: 1,
        cacheMethod: "mla",
      },
    });
  });

  it("publishes a structured canonical model", () => {
    const result = classifyHuggingFaceRepo(repo(), creator);
    expect(result.status).toBe("publishable");
    if (result.status !== "publishable") return;
    expect(result.parsed).toMatchObject({
      format: "BF16",
      sizeLabel: "8B",
      paramsB: 8,
      category: "language",
    });
    expect(result.parsed.minVramGb).toBeGreaterThan(0);
  });

  it("retains approved MoE and active-parameter metadata when the repo name omits it", () => {
    const result = classifyHuggingFaceRepo(repo({
      id: "upstage/Solar-Open2-250B",
      author: "upstage",
      tags: ["license:other", "moe"],
      safetensors: { parameters: { BF16: 250_287_810_304 } },
      cardData: { license: "other" },
      config: { num_experts_per_tok: 8, n_routed_experts: 320 },
    }), {
      owner: "upstage",
      role: "creator",
      familyIds: ["solar"],
    });
    expect(result.status).toBe("publishable");
    if (result.status !== "publishable") return;
    expect(result.parsed).toMatchObject({
      paramsB: 250.287810304,
      activeParamsB: 15,
      isMoe: true,
    });
  });

  it("uses canonical DeepSeek parameters and mixed precision for packed MoE weights", () => {
    const result = classifyHuggingFaceRepo(repo({
      id: "deepseek-ai/DeepSeek-V4-Flash-0731",
      author: "deepseek-ai",
      tags: ["license:mit", "8-bit", "fp8"],
      safetensors: {
        parameters: {
          BF16: 1_483_567_488,
          F8_E4M3: 6_304_038_912,
          I8: 296_352_743_424,
        },
      },
      cardData: { license: "mit" },
      config: {
        expert_dtype: "fp4",
        n_routed_experts: 256,
        num_experts_per_tok: 6,
        quantization_config: { quant_method: "fp8" },
      },
      _akashicWeightBytes: 166_886_535_336,
    }), {
      owner: "deepseek-ai",
      role: "creator",
      familyIds: ["deepseek"],
    });
    expect(result.status).toBe("publishable");
    if (result.status !== "publishable") return;
    expect(result.parsed).toMatchObject({
      format: "FP4 + FP8",
      sizeLabel: "284B",
      paramsB: 284,
      activeParamsB: 13,
      isMoe: true,
      minVramGb: 176,
      recVramGb: 202,
    });
  });

  it("publishes MiniMax H3 as video generation with its inference footprint", () => {
    const result = classifyHuggingFaceRepo(repo({
      id: "MiniMaxAI/MiniMax-H3",
      author: "MiniMaxAI",
      pipeline_tag: "image-text-to-video",
      tags: ["diffusers", "text-to-video"],
      safetensors: undefined,
      cardData: {},
      _akashicWeightBytes: 498_370_198_420,
    }), {
      owner: "MiniMaxAI",
      role: "creator",
      familyIds: ["minimax"],
    });
    expect(result.status).toBe("publishable");
    if (result.status !== "publishable") return;
    expect(result.parsed).toMatchObject({
      paramsB: 33.122992896,
      sizeLabel: "33B",
      category: "video-generation",
      variant: "Generator",
      minVramGb: 152,
      recVramGb: 175,
      runtimes: ["Diffusers", "SGLang", "ComfyUI"],
    });
    expect(result.parsed.capabilities).toContain("video-generation");
    expect(result.parsed.repo.license).toBe("minimax-h3-community");
  });

  it("publishes MiniMax Music3 as a music generator from approved metadata", () => {
    const result = classifyHuggingFaceRepo(repo({
      id: "MiniMaxAI/MiniMax-Music3",
      author: "MiniMaxAI",
      pipeline_tag: "text-to-audio",
      tags: ["diffusers", "music-generation", "text-to-music"],
      safetensors: undefined,
      cardData: {},
    }), {
      owner: "MiniMaxAI",
      role: "creator",
      familyIds: ["minimax"],
    });
    expect(result.status).toBe("publishable");
    if (result.status !== "publishable") return;
    expect(result.parsed).toMatchObject({
      paramsB: 11,
      sizeLabel: "11B",
      category: "audio-speech",
      variant: "Generator",
      minVramGb: 61,
      recVramGb: 70,
      runtimes: ["SGLang Omni", "Diffusers"],
    });
    expect(result.parsed.capabilities).toContain("music");
    expect(result.parsed.repo.license).toBe("minimax-music3-community");
  });

  it("links a provider quantization only through structured base_model metadata", () => {
    const provider: MonitoredSourceRule = {
      owner: "nvidia",
      role: "artifact_provider",
      familyIds: [],
    };
    const result = classifyHuggingFaceRepo(
      repo({
        id: "nvidia/Qwen3-8B-NVFP4",
        author: "nvidia",
        tags: ["quantized", "nvfp4"],
        safetensors: undefined,
        cardData: { base_model: "Qwen/Qwen3-8B" },
      }),
      provider,
    );
    expect(result.status).toBe("publishable");
    if (result.status !== "publishable") return;
    expect(result.parsed.format).toBe("NVFP4");
    expect(result.parsed.repo.baseModels).toEqual(["Qwen/Qwen3-8B"]);

    const noLineage = classifyHuggingFaceRepo(
      repo({ id: "nvidia/Qwen3-8B-NVFP4", author: "nvidia", cardData: {} }),
      provider,
    );
    expect(noLineage).toMatchObject({ status: "skipped", reason: expect.stringContaining("base-model") });
  });

  it("rejects adapters and arbitrary uploads", () => {
    expect(classifyHuggingFaceRepo(repo({ id: "Qwen/Qwen3-8B-LoRA" }), creator)).toMatchObject({
      status: "skipped",
      reason: expect.stringContaining("adapter"),
    });
    expect(classifyHuggingFaceRepo(repo({ siblings: [{ rfilename: "README.md" }] }), creator)).toMatchObject({
      status: "skipped",
      reason: expect.stringContaining("weight") ,
    });
  });

  it.each([
    ["no license", { tags: [], cardData: {} }, "license metadata is missing"],
    ["no parameter count", { id: "Qwen/Qwen3", safetensors: undefined }, "parameter count is not available"],
    ["an unrecognized category", { pipeline_tag: "tabular-regression" }, "pipeline category is not recognized"],
    ["private visibility", { private: true }, "private repository"],
    ["a disabled flag", { disabled: true }, "disabled repository"],
    ["a PEFT tag", { tags: ["license:apache-2.0", "peft"] }, "adapter, checkpoint, demo, or test repository"],
    ["a checkpoint name", { id: "Qwen/Qwen3-8B-checkpoint" }, "adapter, checkpoint, demo, or test repository"],
    ["a demo name", { id: "Qwen/Qwen3-8B-demo" }, "adapter, checkpoint, demo, or test repository"],
  ])("does not publish a canonical repository with %s", (_label, overrides, reason) => {
    expect(classifyHuggingFaceRepo(repo(overrides), creator)).toMatchObject({ status: "skipped", reason });
  });

  it("imports benchmark evidence only from structured model-index metadata", () => {
    const result = classifyHuggingFaceRepo(
      repo({
        cardData: {
          license: "apache-2.0",
          "model-index": [{ results: [{ dataset: { name: "MMLU-Pro" }, metrics: [{ name: "accuracy", value: 0.72 }] }] }],
        },
      }),
      creator,
    );
    expect(result.status).toBe("publishable");
    if (result.status !== "publishable") return;
    expect(result.parsed.benchmarkRows).toEqual([
      expect.objectContaining({ name: "accuracy", result: "0.72", sourceLabel: "MMLU-Pro" }),
    ]);
  });

  it("compacts oversized manifests while retaining weight-file evidence", () => {
    const siblings = Array.from({ length: 9_000 }, (_, index) => ({ rfilename: `assets/${index}.json` }));
    siblings.push({ rfilename: "weights/model.safetensors" });
    const normalized = normalizeHuggingFaceRepo(repo({ siblings }));
    expect(normalized.files.length).toBeLessThanOrEqual(2_048);
    expect(normalized.files).toContain("weights/model.safetensors");
  });

  it("compacts oversized structured metadata before Convex transport", () => {
    const normalized = normalizeHuggingFaceRepo(repo({
      cardData: {
        license: "apache-2.0",
        oversized: Array.from({ length: 9_000 }, (_, index) => index),
      },
    }));
    expect((normalized.cardData.oversized as number[]).length).toBe(2_048);
  });

  it("derives the significant update from weight commits and ignores documentation", () => {
    const weights = [
      {
        type: "file",
        path: "model-00002-of-00002.safetensors",
        size: 20,
        lfs: { oid: "weight-b" },
        lastCommit: { id: "weights-sha", date: "2026-07-21T17:02:54.000Z" },
      },
      {
        type: "file",
        path: "README.md",
        size: 100,
        oid: "docs-only",
        lastCommit: { id: "docs-sha", date: "2026-07-31T12:00:00.000Z" },
      },
      {
        type: "file",
        path: "model-00001-of-00002.safetensors",
        size: 10,
        lfs: { oid: "weight-a" },
        lastCommit: { id: "weights-sha", date: "2026-07-21T17:02:54.000Z" },
      },
    ];
    const metadata = weightMetadataFromTree(weights);
    expect(metadata).toMatchObject({
      fileCount: 2,
      totalBytes: 30,
      lastModified: "2026-07-21T17:02:54.000Z",
      commitSha: "weights-sha",
    });
    expect(weightMetadataFromTree([...weights].reverse())?.manifestHash).toBe(metadata?.manifestHash);
    expect(weightMetadataFromTree([
      ...weights,
      {
        type: "file",
        path: "config.json",
        size: 12,
        oid: "config-only",
        lastCommit: { id: "config-sha", date: "2026-08-01T00:00:00.000Z" },
      },
    ])?.manifestHash).toBe(metadata?.manifestHash);
  });

  it("hashes each weight file's path, size and object ID but not its commit time", () => {
    const hash = (overrides: Record<string, unknown>) => weightMetadataFromTree([{
      type: "file",
      path: "model.safetensors",
      size: 10,
      lfs: { oid: "weight-a" },
      lastCommit: { id: "weights-sha", date: "2026-07-21T17:02:54.000Z" },
      ...overrides,
    }])?.manifestHash;
    const baseline = hash({});
    expect(baseline).toBeTruthy();
    expect(hash({ path: "renamed.safetensors" })).not.toBe(baseline);
    expect(hash({ size: 11 })).not.toBe(baseline);
    expect(hash({ lfs: { oid: "weight-b" } })).not.toBe(baseline);
    expect(hash({ lastCommit: { id: "later-sha", date: "2026-08-01T00:00:00.000Z" } })).toBe(baseline);
  });

  it("retains enriched weight provenance during normalization", () => {
    expect(normalizeHuggingFaceRepo(repo({
      _akashicWeightManifestHash: "manifest",
      _akashicWeightsLastModified: "2026-07-21T17:02:54.000Z",
      _akashicWeightCommitSha: "weights-sha",
    }))).toMatchObject({
      weightManifestHash: "manifest",
      weightsLastModified: "2026-07-21T17:02:54.000Z",
      weightCommitSha: "weights-sha",
    });
  });
});

describe("Hugging Face webhook filtering", () => {
  const payload = {
    event: { scope: "repo.content", action: "update" },
    repo: { id: "stable-42", name: "Qwen/Qwen3-8B", type: "model", headSha: "sha-2" },
    updatedRefs: [{ ref: "refs/heads/main", newSha: "sha-2" }],
  };

  it("accepts model updates to main and produces a stable dedupe key", () => {
    expect(acceptedWebhookEvent(payload)).toMatchObject({
      accepted: true,
      repoId: "stable-42",
      repoName: "Qwen/Qwen3-8B",
    });
    expect(webhookDedupeKey(payload)).toBe("stable-42:repo.content:update:sha-2");
  });

  it("ignores pull-request refs and non-model repositories", () => {
    expect(acceptedWebhookEvent({ ...payload, updatedRefs: [{ ref: "refs/pull/7/head", newSha: "x" }] }).accepted).toBe(false);
    expect(acceptedWebhookEvent({ ...payload, repo: { ...payload.repo, type: "dataset" } }).accepted).toBe(false);
  });

  it("distinguishes config changes on the same repository SHA", () => {
    const configEvent = {
      event: { scope: "repo.config", action: "update" },
      repo: payload.repo,
      updatedConfig: { private: true, gated: false },
    };
    const reordered = {
      ...configEvent,
      updatedConfig: { gated: false, private: true },
    };
    const reverted = {
      ...configEvent,
      updatedConfig: { private: false, gated: false },
    };
    expect(webhookDedupeKey(configEvent)).toBe(webhookDedupeKey(reordered));
    expect(webhookDedupeKey(configEvent)).not.toBe(webhookDedupeKey(reverted));
  });
});

describe("repository config parsing", () => {
  it("accepts trailing commas and NaN written by Python tooling", () => {
    expect(parseConfigJson('{\n  "num_hidden_layers": 28,\n  "rope_scaling": {"factor": 4.0,},\n  "dropout": NaN,\n}\n'))
      .toEqual({ num_hidden_layers: 28, rope_scaling: { factor: 4 }, dropout: null });
  });
  it("treats a Git LFS pointer or non-object content as unavailable", () => {
    expect(parseConfigJson("version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 1234\n")).toBeNull();
    expect(parseConfigJson("[1, 2]")).toBeNull();
    expect(parseConfigJson("\uFEFF{\"model_type\": \"qwen3\"}")).toEqual({ model_type: "qwen3" });
  });
});


it.each([
  ["Inkling-2-Small", 383_072_987_216, "NVFP4"],
  ["Inkling-2-Small-MXFP8", 612_396_527_616, "MXFP8"],
])("uses architectural counts for %s instead of quantized storage", (name, count, format) => {
  const result = classifyHuggingFaceRepo(repo({ id: `thinkingmachines/${name}`, author: "thinkingmachines",
    safetensors: { parameters: { U8: count } } }), { owner: "thinkingmachines", role: "creator", familyIds: ["inkling"] });
  expect(result).toMatchObject({ status: "publishable", parsed: { paramsB: 594, activeParamsB: 17, sizeLabel: "594B", isMoe: true, format } });
});
