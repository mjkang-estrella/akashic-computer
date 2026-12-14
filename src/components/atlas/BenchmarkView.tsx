"use client";

import { useId, useMemo, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowUpRight01Icon } from "@hugeicons/core-free-icons";
import {
  BENCHMARK_CATEGORIES,
  resolveOfficialBenchmarks,
  type BenchmarkCategoryId,
  type ResolvedBenchmark,
} from "@/lib/atlas/benchmarks";
import { benchmarkScale } from "@/lib/atlas/benchmarkScale";
import type { ModelEntry } from "@/lib/atlas/models";
import { parameterCountLabel } from "@/lib/atlas/naming";
import { FamilyLogo } from "./FamilyLogo";

type CategoryFilter = BenchmarkCategoryId | "all";

export function BenchmarkView({
  entries,
  query,
  onOpen,
}: {
  entries: ModelEntry[];
  query: string;
  onOpen: (entry: ModelEntry) => void;
}) {
  const [category, setCategory] = useState<CategoryFilter>("all");
  const benchmarks = useMemo(() => resolveOfficialBenchmarks(entries), [entries]);
  const normalizedQuery = query.trim().toLowerCase();

  const filtered = benchmarks.flatMap((benchmark) => {
    if (category !== "all" && benchmark.category !== category) return [];
    if (!normalizedQuery) return [benchmark];

    const benchmarkMatches = [benchmark.name, benchmark.description, benchmark.metric]
      .join(" ")
      .toLowerCase()
      .includes(normalizedQuery);
    const results = benchmarkMatches
      ? benchmark.results
      : benchmark.results.filter((result) =>
          [
            result.modelName ?? result.entry.name,
            result.entry.family.name,
            result.entry.family.vendor,
          ]
            .join(" ")
            .toLowerCase()
            .includes(normalizedQuery),
        );
    return results.length > 0 ? [{ ...benchmark, results }] : [];
  });

  const resultCount = benchmarks.reduce((total, benchmark) => total + benchmark.results.length, 0);
  const categoryCounts = new Map(
    BENCHMARK_CATEGORIES.map(({ id }) => [
      id,
      benchmarks.filter((benchmark) => benchmark.category === id).length,
    ]),
  );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 pt-3 lg:gap-8 lg:pt-5 lg:grid-cols-[190px_minmax(0,1fr)]">
      <aside className="min-w-0 self-start lg:sticky lg:top-4" aria-label="Benchmark categories">
        <select
          aria-label="Filter benchmarks by category"
          className="min-h-10 w-full rounded-[7px] border border-line bg-panel px-3 text-sm font-semibold lg:hidden"
          value={category}
          onChange={(event) => setCategory(event.target.value as CategoryFilter)}
        >
          <option value="all">All benchmarks ({benchmarks.length})</option>
          {BENCHMARK_CATEGORIES.map((item) => (
            <option key={item.id} value={item.id}>{item.label} ({categoryCounts.get(item.id) ?? 0})</option>
          ))}
        </select>
        <p className="hidden font-display text-[19px] font-semibold lg:block">Benchmarks</p>
        <p className="mt-1 hidden max-w-[30ch] text-[12.5px] leading-relaxed text-muted lg:block">
          Official scores published by model creators.
        </p>
        <nav className="mt-4 hidden pb-1 lg:block" aria-label="Filter benchmarks">
          <CategoryButton
            label="All benchmarks"
            count={benchmarks.length}
            active={category === "all"}
            onClick={() => setCategory("all")}
          />
          {BENCHMARK_CATEGORIES.map((item) => (
            <CategoryButton
              key={item.id}
              label={item.label}
              count={categoryCounts.get(item.id) ?? 0}
              active={category === item.id}
              onClick={() => setCategory(item.id)}
            />
          ))}
        </nav>
      </aside>

      <div id="benchmark-results" className="min-w-0">
        <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line pb-4">
          <div>
            <div className="eyebrow hidden lg:block">Benchmarks</div>
            <h1 className="font-display text-[25px] font-semibold">Open model leaderboards</h1>
            <p className="mt-1 max-w-[72ch] text-[13px] leading-relaxed text-muted">
              Blue marks the highest score. Each chart scales to the scores shown.
            </p>
          </div>
          <span className="hidden font-mono text-[11.5px] text-faint lg:block">
            {benchmarks.length} benchmarks · {resultCount} sourced results
          </span>
        </header>

        <div className="border-b border-line bg-panel2/45 px-3 py-2 text-[12px] leading-relaxed text-muted">
          Creator-reported scores may use different prompts and evaluation settings. Check the sources for close results.
        </div>

        {filtered.length === 0 ? (
          <div className="py-16 text-center">
            <h2 className="font-display text-[18px] font-semibold">No matching benchmark results</h2>
            <p className="mt-1 text-[13px] text-muted">
              Search by benchmark, model, family, or company.
            </p>
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-1 gap-4 xl:grid-cols-2">
            {filtered.map((benchmark) => (
              <section
                key={benchmark.id}
                id={`benchmark-${benchmark.id}`}
                className="surface min-w-0 scroll-mt-4 p-4"
              >
                <header className="xl:min-h-[92px]">
                  <div>
                    <span className="font-mono text-[11px] font-semibold uppercase text-faint">
                      {BENCHMARK_CATEGORIES.find((item) => item.id === benchmark.category)?.label}
                    </span>
                    <h2 className="mt-0.5 font-display text-[21px] font-semibold">{benchmark.name}</h2>
                    <p className="mt-1 max-w-[68ch] text-[12.5px] leading-relaxed text-muted">
                      {benchmark.description}
                    </p>
                  </div>
                </header>

                <BenchmarkBarChart benchmark={benchmark} onOpen={onOpen} />
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function BenchmarkBarChart({
  benchmark,
  onOpen,
}: {
  benchmark: ResolvedBenchmark;
  onOpen: (entry: ModelEntry) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const results = expanded ? benchmark.results : benchmark.results.slice(0, 8);
  const { ticks, baseline, fraction } = benchmarkScale(results.map(result => result.score), benchmark.maxScore);
  const percent = (score: number) => `${fraction(score) * 100}%`;

  return (
    <>
      <p className="mt-2 font-mono text-xs text-muted">
        {benchmark.metric} · {benchmark.results.length} {benchmark.results.length === 1 ? "model" : "models"}
      </p>
      <div className="overflow-x-auto pt-7 pb-1">
        <div className="relative ml-12 mr-1" style={{ minWidth: results.length * 46 }}>
          <div aria-hidden="true" className="absolute inset-x-0 top-0 h-48">
            {ticks.map((tick) => (
              <div
                key={tick}
                className={`absolute inset-x-0 border-t border-line ${tick !== baseline ? "border-dashed" : ""}`}
                style={{ bottom: percent(tick) }}
              >
                <span className={`absolute right-full mr-2 -translate-y-1/2 font-mono text-xs ${tick === baseline && baseline > 0 ? "font-bold text-meta" : "text-muted"}`}>
                  {tick}
                </span>
              </div>
            ))}
          </div>
          <ol id={listId} aria-label={`${benchmark.name} ranked results`} className="relative flex pb-36">
            {results.map((result) => {
              const name = result.modelName ?? result.entry.name;
              const leader = result.rank === 1;
              return (
                <li key={result.repo} value={result.rank} className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onOpen(result.entry)}
                    aria-label={`Open ${name}, ranked ${result.rank} with a score of ${result.score}`}
                    title={`${name} · #${result.rank} · ${result.score} ${benchmark.metric}`}
                    className="group relative flex h-48 w-full items-end justify-center"
                  >
                    <span
                      aria-hidden="true"
                      className={`relative w-[72%] max-w-14 rounded-t-[4px] group-hover:bg-ink group-focus-visible:bg-ink ${leader ? "bg-meta" : "bg-faint"}`}
                      style={{ height: percent(result.score) }}
                    >
                      <span className={`absolute bottom-full left-1/2 mb-1 -translate-x-1/2 bg-panel px-0.5 font-mono text-[13px] font-semibold tabular-nums ${leader ? "text-meta" : "text-ink"}`}>
                        {result.score}
                      </span>
                    </span>
                    <span className={`absolute right-1/2 top-full mt-3 w-32 origin-top-right -rotate-[62deg] text-right text-[12px] leading-4 [overflow-wrap:anywhere] group-hover:underline group-focus-visible:underline ${leader ? "font-bold text-meta" : "font-medium"}`}>
                      {name}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      {benchmark.results.length > 8 && (
        <button type="button" aria-expanded={expanded} aria-controls={listId}
          onClick={() => setExpanded(!expanded)} className="mb-2 min-h-9 rounded-[7px] border border-line px-3 text-[13px] font-semibold hover:border-ink">
          {expanded ? "Show top 8" : `Show all ${benchmark.results.length}`}
        </button>
      )}
      <details className="border-t border-line text-[13px]">
        <summary className="cursor-pointer pt-3 font-semibold text-muted hover:text-ink">
          Rankings, sources and protocol
        </summary>
        <p className="my-3 leading-relaxed text-muted">{benchmark.protocol}</p>
        {benchmark.results.map((result) => {
          const name = result.modelName ?? result.entry.name;
          return (
            <div key={result.repo} className="flex items-start gap-2 border-t border-linesoft py-3">
              <span className="w-5 font-mono text-muted">{result.rank}</span>
              <FamilyLogo familyId={result.entry.family.id} familyName={result.entry.family.name} size={20} />
              <div className="min-w-0 flex-1 break-words">
                <button type="button" onClick={() => onOpen(result.entry)} className="text-left font-semibold hover:underline">{name}</button>
                <p className="mt-1 text-xs text-muted">
                  {parameterCountLabel(result.entry.size)} ·{" "}
                  <a href={result.sourceUrl} target="_blank" rel="noreferrer" aria-label={`Open ${result.sourceLabel} for ${name}`} className="text-meta hover:underline">
                    {result.sourceLabel}
                    <HugeiconsIcon icon={ArrowUpRight01Icon} size={14} className="inline" aria-hidden="true" />
                  </a>
                  {result.note && ` · ${result.note}`}
                </p>
              </div>
              <span className="font-mono font-semibold">{result.score}</span>
            </div>
          );
        })}
      </details>
    </>
  );
}

function CategoryButton({
  label,
  count,
  active,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex min-w-max items-center justify-between gap-5 rounded-[7px] px-2.5 py-2 text-left text-[12.5px] font-semibold transition-colors lg:mb-0.5 lg:w-full ${
        active ? "bg-ink text-paper" : "text-muted hover:bg-panel hover:text-ink"
      }`}
    >
      <span>{label}</span>
      <span className={`font-mono text-[11px] ${active ? "text-paper/65" : "text-faint"}`}>{count}</span>
    </button>
  );
}
