import { expect } from "vitest";
import type { TestConvex } from "convex-test";
import type schema from "../convex/schema";
import { catalogSummary, type PublishedCatalogEntry } from "../src/lib/atlas/published";

/** Every published entry has exactly one list summary derived from it, and no summary outlives its entry. */
export async function expectCatalogSummariesConsistent(t: TestConvex<typeof schema>) {
  await t.run(async (ctx) => {
    const entries = await ctx.db.query("catalogEntries").collect();
    const summaries = await ctx.db.query("catalogSummaries").collect();
    for (const entry of entries) {
      const matching = summaries.filter((summary) => summary.slug === entry.slug);
      expect(matching.map((summary) => summary.payload), `list summary for ${entry.slug}`)
        .toEqual([catalogSummary(entry.payload as PublishedCatalogEntry)]);
    }
    const slugs = new Set(entries.map((entry) => entry.slug));
    expect(summaries.map((summary) => summary.slug).filter((slug) => !slugs.has(slug))).toEqual([]);
  });
}
