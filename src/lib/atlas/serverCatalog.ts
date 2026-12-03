import { cache } from "react";
import { unstable_cache } from "next/cache";
import { CATALOG_CHANGES_TAG, CATALOG_LIST_TAG, CATALOG_TAG, catalogModelTag, isValidCatalogSlug } from "./cacheTags";
import type { PublishedCatalogEntry, PublishedCatalogSummary } from "./published";
import type { MaterialChange } from "./types";
import { ggufFiles, type GgufFile } from "./ggufFiles";
import type { ArtifactBuild } from "./artifactBuilds";

/**
 * Server-rendered pages read the same public Convex queries as the browser, through
 * Next's data cache so crawlers and visitors share cached reads instead of each
 * opening a live Convex subscription.
 *
 * Convex revalidates these tags when public data changes (see convex/siteRevalidation.ts);
 * this interval is only a safety net. Route segment `revalidate` exports repeat it as a literal.
 */
export const CATALOG_REVALIDATE_SECONDS = 86_400;
export const CATALOG_STATUS_REVALIDATE_SECONDS = 300;

export interface PublishedCatalogSnapshot {
  entries: PublishedCatalogSummary[];
  syncedAt: number;
  revision: string;
}

export interface PublicCatalogStatus {
  syncedAt: number | null;
  catalogStale: boolean;
}

function convexUrl(): string | null {
  const value = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href.replace(/\/$/, "") : null;
  } catch {
    return null;
  }
}

/**
 * Queries Convex over HTTP and caches only confirmed `status === "success"` responses via
 * `unstable_cache` (throwing on HTTP/Convex errors so Next.js never caches a failure).
 * Undefined means the catalog is unavailable; callers fall back cleanly.
 */
async function publicQuery<T>(
  path: string,
  args: Record<string, unknown>,
  tags: string[],
  revalidate = CATALOG_REVALIDATE_SECONDS,
): Promise<T | undefined> {
  const url = convexUrl();
  if (!url) return undefined;
  const bodyKey = JSON.stringify({ path, args });
  const loader = unstable_cache(
    async (): Promise<T> => {
      const response = await fetch(`${url}/api/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, args, format: "json" }),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`Convex query ${path} returned ${response.status}`);
      const body = (await response.json()) as { status?: string; value?: T };
      if (body.status !== "success") throw new Error(`Convex query ${path} failed`);
      return body.value as T;
    },
    ["convex-public-query", url, bodyKey],
    { revalidate, tags: [CATALOG_TAG, ...tags] },
  );
  try {
    return await loader();
  } catch {
    return undefined;
  }
}

export const getCatalogSnapshot = cache(() =>
  publicQuery<PublishedCatalogSnapshot>("catalog:listPublished", {}, [CATALOG_LIST_TAG]),
);

/**
 * Published list entries only. The snapshot's `syncedAt` and `revision` change on every
 * sync, so they are kept out of static page HTML; `/api/catalog/status` supplies them.
 */
export const getCatalogEntries = cache(async () => {
  const snapshot = await getCatalogSnapshot();
  return snapshot?.entries;
});

/** Null is a confirmed absence; undefined means the catalog could not be reached. */
export const getCatalogEntry = cache((slug: string) => {
  if (!isValidCatalogSlug(slug)) return Promise.resolve<PublishedCatalogEntry | null | undefined>(null);
  return publicQuery<PublishedCatalogEntry | null>("catalog:getBySlug", { slug }, [catalogModelTag(slug)]);
});

export const getRecentChanges = cache((limit: number) =>
  publicQuery<MaterialChange[]>("intelligence:listRecentChanges", { limit }, [CATALOG_CHANGES_TAG]),
);

/** Lightweight 5-minute cached status for the homepage hero sync indicator. */
export const getCatalogStatus = cache(async (): Promise<PublicCatalogStatus | undefined> => {
  const now = Math.floor(Date.now() / (CATALOG_STATUS_REVALIDATE_SECONDS * 1000)) *
    (CATALOG_STATUS_REVALIDATE_SECONDS * 1000);
  const direct = await publicQuery<PublicCatalogStatus>(
    "catalog:publicStatus",
    { now },
    [],
    CATALOG_STATUS_REVALIDATE_SECONDS,
  );
  if (direct) return direct;
  // Graceful fallback before `catalog:publicStatus` is deployed on Convex.
  const snapshot = await getCatalogSnapshot();
  return snapshot ? { syncedAt: snapshot.syncedAt, catalogStale: false } : undefined;
});

const MAX_GGUF_MANIFEST_PAGES = 12;

/**
 * Server-cached GGUF file manifests for a model page, tagged with the model's cache tag
 * so visitors get exact GGUF quant rows immediately in SSR HTML with zero Convex queries.
 * Returns `undefined` if any repository fails or exceeds the page cap so the client can
 * fall back safely rather than exposing a partial manifest.
 */
export async function getGgufFilesForModel(
  slug: string,
  repos: string[],
): Promise<Record<string, GgufFile[]> | undefined> {
  const uniqueRepos = [...new Set(repos)];
  if (uniqueRepos.length === 0) return {};
  const tag = catalogModelTag(slug);
  let incomplete = false;
  const results = await Promise.all(
    uniqueRepos.map(async (repo): Promise<[string, GgufFile[]] | null> => {
      const builds: ArtifactBuild[] = [];
      let cursor: string | null = null;
      let revision: string | undefined;
      let finished = false;
      for (let pageIndex = 0; pageIndex < MAX_GGUF_MANIFEST_PAGES; pageIndex += 1) {
        const page: { page: ArtifactBuild[]; isDone: boolean; continueCursor: string } | undefined =
          await publicQuery(
            "artifactBuilds:list",
            {
              repo,
              ...(revision ? { revision } : {}),
              paginationOpts: { numItems: 50, cursor },
            },
            [tag],
          );
        if (!page) {
          incomplete = true;
          return null;
        }
        builds.push(...page.page);
        if (pageIndex === 0 && page.page[0]?.revision) revision = page.page[0].revision;
        if (page.isDone || !page.continueCursor) {
          finished = true;
          break;
        }
        cursor = page.continueCursor;
      }
      if (!finished) {
        incomplete = true;
        return null;
      }
      const files = ggufFiles(builds);
      return files.length > 0 ? [repo, files] : null;
    }),
  );
  if (incomplete) return undefined;
  return Object.fromEntries(results.filter((item): item is [string, GgufFile[]] => item !== null));
}
