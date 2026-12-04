import { describe, expect, it } from "vitest";
import { parseEvidenceImport, compareEvidence, fidelityLabel, fidelitySortValue, decodeMedian, performanceSummary, evidenceAssessments,
  applicableEvidence, orderByMetric, publicationProjection, type EvidenceReport } from "./evidence";
import { deploymentMatchKey, decimalGbToBytes, workloadSchema } from "./deployments";
import { fixtureReport, fixtureFidelity, fixtureDeployment } from "../../../test/deploymentFixture";
const importErrors = (value: unknown) => parseEvidenceImport(JSON.stringify(value)).errors;
describe("evidence boundaries", () => {
  it("retains a system snapshot and refuses to reinterpret it as a peak", () => {
    const report = { ...fixtureReport, memory: [{ kind: "snapshot", scope: "system", bytes: 54735187968, method: "MemTotal minus MemAvailable", swapBytes: 0 }] };
    expect(parseEvidenceImport(JSON.stringify(report)).reports).toHaveLength(1);
    report.memory[0].kind = "peak";
    expect(parseEvidenceImport(JSON.stringify(report)).errors.join()).toContain("sampling interval");
  });
  it("keeps missing metrics absent, preserves truncation and rejects hidden extra fields", () => {
    const parsed = parseEvidenceImport(JSON.stringify(fixtureReport));
    expect(parsed.errors).toEqual([]);
    expect(parsed.reports[0].trials![0].ttftSeconds).toBeUndefined();
    expect(decodeMedian(parsed.reports[0])).toBe(53.15867051725467);
    expect(parseEvidenceImport(JSON.stringify({ ...fixtureReport, apiKey: "not-allowed" })).errors).toHaveLength(1);
  });
  it("does not claim a winner for draft lengths measured once per prompt", () => {
    const a = structuredClone(fixtureReport), b = structuredClone(fixtureReport);
    for (const report of [a, b]) Object.assign(report.deployment!.settings, { temperature: 0, seed: 1234,
      threads: 16, batch: 2048, ubatch: 512, chatTemplate: "embedded-jinja", flashAttention: "on", offload: "all" });
    a.deployment!.settings.mtp = "draft-mtp"; a.deployment!.settings.draftMax = 2;
    b.deployment!.settings.mtp = "draft-mtp"; b.deployment!.settings.draftMax = 3;
    expect(compareEvidence(a, b, "mtp").conclusion).toContain("no established winner");
    b.deployment!.settings.thinking = "off";
    expect(compareEvidence(a, b, "mtp").comparable).toBe(false);
  });
  it("does not align two equally unknown protocols or different filled contexts", () => {
    expect(compareEvidence(fixtureReport, fixtureReport).reasons).toContain("temperature is unrecorded");
    const b = structuredClone(fixtureReport);
    b.trials![0].promptTokens = 43225;
    expect(compareEvidence(fixtureReport, b).reasons).toContain("Prompt cases, filled context, output lengths or cached tokens differ");
  });
  it("retains short and long workload speeds, largest input and setup snapshots regardless of reference order", () => {
    const short = structuredClone(fixtureReport), long = structuredClone(fixtureReport);
    short.trials![0].decodeTps = 74.9650;
    short.memory = [{ kind: "snapshot", scope: "system", bytes: 54735187968, method: "Setup observation" }];
    long.id = "long"; long.protocol.id = "long";
    long.trials![0] = { caseId: "long", promptTokens: 43225, generatedTokens: 512, decodeTps: 51.3652, prefillSeconds: 57.4154, finishReason: "length" };
    const summary = performanceSummary([short, long]);
    expect(summary.reports.map(decodeMedian)).toEqual([74.9650, 51.3652]);
    expect(summary.largestInput).toBe(43225);
    expect(summary.memory[0].observation.bytes).toBe(54735187968);
    expect(summary.sortableDecode).toBeNull();
    expect(performanceSummary([long, short]).largestInput).toBe(43225);
    short.trials![0].finishReason = "error";
    expect(decodeMedian(short)).toBeNull();
  });
  it("keeps performance attached after bookkeeping changes but detaches for driver/device changes", () => {
    const a = fixtureReport.deployment!, b = structuredClone(a);
    b.computer.name = "Saved Framework"; b.computer.revision++;
    b.computer.source = "manual"; b.computer.observedAt = 123;
    b.computer.pools[0].label = "My RAM"; b.computer.pools[0].usableBytes = 125 * 2 ** 30;
    expect(deploymentMatchKey(a)).toBe(deploymentMatchKey(b));
    b.computer.environment = { os: undefined, kernel: "  " }; b.computer.topology = "";
    expect(deploymentMatchKey(a)).toBe(deploymentMatchKey(b));
    b.computer.environment = { driver: "Different driver" };
    expect(deploymentMatchKey(a)).not.toBe(deploymentMatchKey(b));
    expect(workloadSchema.parse({ ...a.workload, totalMemoryBytes: decimalGbToBytes("32.2"), reserveBytes: decimalGbToBytes("8.2") }))
      .toMatchObject({ totalMemoryBytes: 32200000000, reserveBytes: 8200000000 });
  });
  it("normalizes explicit Top-1 units and never transfers unbound KLD", () => {
    const fidelity: EvidenceReport = { schemaVersion: 2, id: "external", modelSlug: fixtureReport.modelSlug,
      artifactRepo: "AesSedai/example", kind: "fidelity", source: { label: "External", origin: "published", limitations: [] },
      protocol: { cache: "unknown", aggregation: "source-reported" }, fidelity: { kld: 0, top1: { value: .92, unit: "fraction" } } };
    expect(fidelityLabel(fidelity)).toBe("KLD 0 · Top-1 92.00%");
    expect(compareEvidence(fidelity, fidelity).comparable).toBe(false);
    fidelity.fidelity!.top1!.value = 92;
    expect(parseEvidenceImport(JSON.stringify(fidelity)).errors).toHaveLength(1);
  });
  it("preserves reported uncertainty and requires a common fidelity metric and definition", () => {
    const a: EvidenceReport = { schemaVersion: 2, id: "fidelity", modelSlug: fixtureReport.modelSlug,
      artifactRepo: fixtureReport.artifactRepo, buildKey: fixtureReport.buildKey, kind: "fidelity",
      source: { label: "Published example", origin: "published", limitations: [] },
      protocol: { cache: "unknown", aggregation: "source-reported", dataset: "dataset", datasetRevision: "1",
        tokenizer: "tokenizer", tool: "tool", toolVersion: "1", referenceRepo: "reference", referenceRevision: "1",
        kldDirection: "reference-to-quant", top1Definition: "argmax token agreement" },
      fidelity: { kld: 0.005988, uncertainty: { value: 0.000117, kind: "standard-error" } } };
    expect(fidelityLabel(a)).toContain("0.000117 (standard error)");
    const b = structuredClone(a);
    b.fidelity = { top1: { value: 98, unit: "percent" } };
    expect(compareEvidence(a, b).reasons).toContain("No shared fidelity metric");
    a.fidelity!.top1 = b.fidelity.top1;
    b.fidelity.kld = 0.006;
    b.protocol.top1Definition = "different denominator";
    expect(compareEvidence(a, b).comparable).toBe(false);
    const pairs = evidenceAssessments([{ label: "A", reports: [fixtureReport, a] }, { label: "B", reports: [b] },
      { label: "C", reports: [fixtureReport, b] }]);
    expect(pairs.filter((p) => p.kind === "fidelity")).toHaveLength(3);
    expect(pairs.filter((p) => p.kind === "performance")).toHaveLength(1);
    a.protocol.id = "ctx512"; b.protocol.id = "ctx8192";
    a.protocol.sampleCount = 512; b.protocol.sampleCount = 8192;
    expect(compareEvidence(a, b).reasons).toContain("Fidelity protocol id differs");
    expect(compareEvidence(a, b).reasons).toContain("Fidelity protocol sampleCount differs");
    expect(fidelitySortValue([a, b], "kld")).toBeNull();
    expect(fidelitySortValue([a], "kld")).toBe(0.005988);
  });
  it("rejects null placeholders instead of reading them as missing values", () => {
    const errors = importErrors({ ...fixtureFidelity, fidelity: { kld: null } });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("fidelity.kld");
  });
  it.each([
    ["no deployment", { ...fixtureReport, deployment: undefined }],
    ["no exact build", { ...fixtureReport, buildKey: undefined }],
    ["no trials", { ...fixtureReport, trials: [] }],
  ])("rejects performance with %s", (_, report) => {
    expect(importErrors(report).join()).toContain("Performance requires an exact deployment and trials");
  });
  it("replaces the configuration id, label and workload name on publication without touching the private report", () => {
    const original = structuredClone(fixtureReport);
    expect(publicationProjection(fixtureReport).deployment).toMatchObject({
      id: "published", label: "Published configuration", workload: { name: "Published workload" } });
    expect(fixtureReport).toEqual(original);
  });
  it("keeps evidence for another or unknown file out of the selected file's metrics", () => {
    const other = { ...fixtureFidelity, id: "other", buildKey: "another-build" };
    const unbound = { ...fixtureFidelity, id: "unbound", buildKey: undefined };
    expect(applicableEvidence([other, unbound], fixtureDeployment)).toEqual([]);
    expect(fidelitySortValue(applicableEvidence([other, unbound], fixtureDeployment), "kld")).toBeNull();
    expect(applicableEvidence([other, fixtureFidelity, unbound], fixtureDeployment)).toEqual([fixtureFidelity]);
  });
  it("keeps unknown and multi-report options in place when ordering by a metric", () => {
    const kld = (id: string, value: number) => ({ ...fixtureFidelity, id, fidelity: { kld: value } });
    const options = [[], [kld("a", 5)], [kld("b", 1), kld("c", 2)], [kld("d", 3)]];
    const ordered = orderByMetric(options, (reports) => fidelitySortValue(reports, "kld") ?? Infinity);
    expect(ordered).toEqual([options[0], options[3], options[2], options[1]]);
  });
  it("accepts imports up to 1 MiB and 100 reports, and records up to 64 KiB and 100 trials", () => {
    const one = JSON.stringify(fixtureReport), bytes = (text: string) => new TextEncoder().encode(text).length;
    expect(parseEvidenceImport(one + " ".repeat(1_048_576 - bytes(one))).reports).toHaveLength(1);
    expect(parseEvidenceImport(one + " ".repeat(1_048_577 - bytes(one))).errors).toEqual(["Import exceeds 1 MiB."]);
    const batch = (n: number) => Array.from({ length: n }, (_, i) => ({ ...fixtureReport, id: "report-" + i }));
    expect(parseEvidenceImport(JSON.stringify(batch(100))).reports).toHaveLength(100);
    expect(importErrors(batch(101))).toEqual(["Select 1–100 reports per import."]);
    const padded = (size: number) => ({ ...fixtureReport, padding: "x".repeat(size - bytes(JSON.stringify({ ...fixtureReport, padding: "" }))) });
    expect(importErrors(padded(65536)).join()).not.toContain("64 KiB");
    expect(importErrors(padded(65537))).toEqual(["Record 1: exceeds 64 KiB."]);
    const trials = (n: number) => ({ ...fixtureReport, trials: Array.from({ length: n }, () => fixtureReport.trials![0]) });
    expect(importErrors(trials(100))).toEqual([]);
    expect(importErrors(trials(101)).join()).toContain("trials");
  });
});
