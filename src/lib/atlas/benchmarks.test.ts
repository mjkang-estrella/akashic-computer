import { describe, expect, it } from "vitest";
import { benchmarkScale } from "./benchmarkScale";
import { OFFICIAL_BENCHMARKS, resolveOfficialBenchmarks } from "./benchmarks";
import { modelEntry } from "../../../test/catalogFixture";

const benchmarkEntries = [...new Set(
  OFFICIAL_BENCHMARKS.flatMap((benchmark) => benchmark.results.map((result) => result.repo)),
)].map((repo, index) => modelEntry({
  slug: `benchmark-model-${index}`,
  repo,
  releaseName: repo.split("/").at(-1) ?? repo,
}));

describe("official benchmark leaderboards", () => {
  it("uses unique benchmark identifiers", () => {
    const ids = OFFICIAL_BENCHMARKS.map((benchmark) => benchmark.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("contains no duplicate repository in one benchmark", () => {
    for (const benchmark of OFFICIAL_BENCHMARKS) {
      const repos = benchmark.results.map((result) => result.repo);
      expect(new Set(repos).size, benchmark.name).toBe(repos.length);
    }
  });

  it("resolves every curated result against the catalog snapshot", () => {
    const resolved = resolveOfficialBenchmarks(benchmarkEntries);
    const expected = OFFICIAL_BENCHMARKS.reduce(
      (total, benchmark) => total + benchmark.results.length,
      0,
    );
    const actual = resolved.reduce(
      (total, benchmark) => total + benchmark.results.length,
      0,
    );
    expect(actual).toBe(expected);
  });

  it("sorts higher scores first and assigns stable tie ranks", () => {
    for (const benchmark of resolveOfficialBenchmarks(benchmarkEntries)) {
      expect(benchmark.results.length, benchmark.name).toBeGreaterThanOrEqual(2);
      for (let index = 1; index < benchmark.results.length; index += 1) {
        const previous = benchmark.results[index - 1];
        const current = benchmark.results[index];
        expect(previous.score).toBeGreaterThanOrEqual(current.score);
        if (previous.score === current.score) expect(current.rank).toBe(previous.rank);
      }
    }
  });
});

describe("benchmark chart scale", () => {
  const ticksFor = (...values: number[]) => benchmarkScale(values, 100).ticks;

  it("ignores missing peer scores and scales point indexes beyond 100", () => {
    const scale = benchmarkScale([null, 102, undefined, 104]);
    expect(scale.ticks).toEqual(benchmarkScale([102, 104]).ticks);
    expect(scale.fraction(102)).toBeGreaterThan(0);
    expect(scale.fraction(104)).toBeLessThanOrEqual(1);
    expect(scale.fraction(104)).toBeGreaterThan(scale.fraction(102));
    expect(benchmarkScale([null, undefined]).ticks).toEqual(ticksFor());
  });

  it("adapts to close scores at any level", () => {
    for (const low of [12, 48, 93]) {
      const ticks = ticksFor(low, low + 1.7);
      expect(ticks[0]).toBeLessThan(low);
      expect(ticks.at(-1)!).toBeGreaterThanOrEqual(low + 1.7);
      expect(ticks.at(-1)! - ticks[0]).toBeLessThan(5);
    }
  });

  it("keeps ties, single results and boundary scores on a valid scale", () => {
    for (const values of [[0, 100], [84, 84], [100], [0, 0.1], [99.9, 100]]) {
      const ticks = ticksFor(...values);
      expect(ticks[0]).toBeLessThanOrEqual(Math.min(...values));
      expect(ticks.at(-1)!).toBeGreaterThanOrEqual(Math.max(...values));
      expect(ticks.every((tick, i) => tick >= 0 && tick <= 100 && (!i || tick > ticks[i - 1]))).toBe(true);
    }
  });
});
