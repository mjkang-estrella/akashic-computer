/** Round the visible score range to readable ticks, leaving space below the shortest bar. */
function benchmarkTicks(scores: number[], maxScore: number): number[] {
  const low = Math.min(...scores);
  const high = Math.max(...scores);
  if (!scores.length || low === high) return [0, 1, 2, 3, 4].map(i => i * maxScore / 4);

  // Aim for about four intervals. Keep tiny differences in proportion to score precision.
  const target = Math.max((high - low) / 3, maxScore / 200);
  const unit = 10 ** Math.floor(Math.log10(target));
  const step = unit * [1, 2, 2.5, 5, 10].reduce((best, candidate) =>
    Math.abs(candidate * unit - target) < Math.abs(best * unit - target) ? candidate : best,
  );
  const first = Math.max(0, Math.floor(low / step) - 1);
  const last = Math.ceil(high / step);
  return Array.from({ length: last - first + 1 }, (_, i) =>
    Math.min(maxScore, Number(((first + i) * step).toPrecision(10))),
  );
}

/** Missing measurements have no effect on the axis. Point indexes can exceed 100. */
export function benchmarkScale(values: (number | null | undefined)[], maxScore?: number) {
  const scores = values.filter((value): value is number => value != null && Number.isFinite(value));
  const ceiling = maxScore ?? Math.ceil(Math.max(100, ...scores) / 25) * 25;
  const ticks = benchmarkTicks(scores, ceiling);
  const baseline = ticks[0];
  const range = ticks[ticks.length - 1] - baseline;
  return { ticks, baseline, fraction: (score: number) => (score - baseline) / range };
}
