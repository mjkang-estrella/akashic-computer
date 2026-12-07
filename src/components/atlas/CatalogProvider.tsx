"use client";

import { createContext, useContext, useMemo, useState, useEffect, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import type { ModelEntry } from "@/lib/atlas/models";
import {
  hydrateCatalogListItems,
  hydratePublishedEntries,
  type CatalogListItem,
  type PublishedCatalogEntry,
  type PublishedCatalogSummary,
} from "@/lib/atlas/published";
import type { Family, MaterialChange } from "@/lib/atlas/types";

interface CatalogContextValue {
  entries: ModelEntry[];
  families: Family[];
  materialChanges: MaterialChange[];
  revision: string;
  syncedAt: number | null;
  health: {
    level: "healthy" | "degraded" | "stale";
    catalogStale: boolean;
    catalogDegraded: boolean;
    sourceTotal: number;
    freshSourceCount: number;
    staleSourceCount: number;
    failingSourceCount: number;
    retryingSourceCount: number;
    staleSources: string[];
    pendingWebhookCount: number;
    failedWebhookCount: number;
    webhookStale: boolean;
    lastCompletedAuditAt: number | null;
  } | null;
  loading: boolean;
  /** True while a page's server-rendered entries stand in for the full catalog list. */
  snapshot: boolean;
}

interface CachedCatalogPayload {
  entries: PublishedCatalogSummary[];
  recentChanges: MaterialChange[];
  syncedAt: number;
  revision: string;
}

interface CachedStatusPayload {
  syncedAt: number | null;
  catalogStale: boolean;
}

const loadingCatalog: CatalogContextValue = {
  entries: [],
  families: [],
  materialChanges: [],
  revision: "loading",
  syncedAt: null,
  health: null,
  loading: true,
  snapshot: false,
};

const CatalogContext = createContext<CatalogContextValue | null>(null);
const SnapshotContext = createContext<CatalogContextValue | null>(null);

// Module-level session caches so client navigations reuse CDN-cached responses with
// zero redundant fetches and zero live Convex subscriptions on public catalog routes.
let catalogCache: CachedCatalogPayload | null = null;
let catalogInflight: Promise<CachedCatalogPayload | null> | null = null;
const entryCache = new Map<string, PublishedCatalogEntry | null>();
const entryInflight = new Map<string, Promise<PublishedCatalogEntry | null | undefined>>();

const RETRY_DELAYS_MS = [1_000, 3_000, 6_000];

export function fetchCachedCatalog(): Promise<CachedCatalogPayload | null> {
  if (catalogCache) return Promise.resolve(catalogCache);
  if (catalogInflight) return catalogInflight;
  catalogInflight = (async () => {
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        const response = await fetch("/api/catalog");
        if (response.ok) {
          const payload = (await response.json()) as CachedCatalogPayload;
          catalogCache = payload;
          return payload;
        }
      } catch (error) {
        console.warn(`Failed to load the catalog (attempt ${attempt + 1})`, error);
      }
      if (attempt < RETRY_DELAYS_MS.length) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
      }
    }
    return null;
  })().finally(() => {
    catalogInflight = null;
  });
  return catalogInflight;
}

export function fetchCachedCatalogEntry(
  slug: string,
): Promise<PublishedCatalogEntry | null | undefined> {
  if (entryCache.has(slug)) return Promise.resolve(entryCache.get(slug) ?? null);
  const inflight = entryInflight.get(slug);
  if (inflight) return inflight;
  const promise = (async () => {
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        const response = await fetch(`/api/catalog/${encodeURIComponent(slug)}`);
        if (response.status === 404) {
          entryCache.set(slug, null);
          return null;
        }
        if (response.ok) {
          const body = (await response.json()) as { entry?: PublishedCatalogEntry | null };
          const entry = body.entry ?? null;
          entryCache.set(slug, entry);
          return entry;
        }
      } catch (error) {
        console.warn(`Failed to load catalog entry "${slug}" (attempt ${attempt + 1})`, error);
      }
      if (attempt < RETRY_DELAYS_MS.length) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
      }
    }
    return undefined;
  })().finally(() => {
    entryInflight.delete(slug);
  });
  entryInflight.set(slug, promise);
  return promise;
}

function absoluteHttpUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.href.replace(/\/$/, "");
  } catch {
    return null;
  }
}

export function catalogSubscriptions(pathname: string) {
  const comparison = pathname === "/compare" || pathname.startsWith("/compare/");
  return {
    list: ["/", "/models", "/benchmarks", "/search"].includes(pathname) || comparison,
    // Home lists recent changes; saved comparisons flag changes to their selected models.
    changes: pathname === "/" || comparison,
    health: pathname === "/",
  };
}

/** Routes that do not receive a full server CatalogSnapshot and need the cached /api/catalog JSON. */
function needsClientCatalog(pathname: string): boolean {
  return pathname === "/search" || pathname === "/compare" || pathname.startsWith("/compare/");
}

function RemoteCatalogProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const subscriptions = catalogSubscriptions(pathname);
  const fetchClientList = needsClientCatalog(pathname);
  const [payload, setPayload] = useState<CachedCatalogPayload | null>(() => catalogCache);
  const [status, setStatus] = useState<CachedStatusPayload | null>(null);

  useEffect(() => {
    if (!fetchClientList || payload) return;
    let active = true;
    void fetchCachedCatalog().then((data) => {
      if (active && data) setPayload(data);
    });
    return () => { active = false; };
  }, [fetchClientList, payload]);

  useEffect(() => {
    if (!subscriptions.health) return;
    let active = true;
    const loadStatus = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void fetch("/api/catalog/status")
        .then(async (response) => {
          if (!response.ok) return;
          const next = (await response.json()) as CachedStatusPayload;
          if (active) setStatus(next);
        })
        .catch((error) => {
          console.warn("Failed to load catalog status", error);
        });
    };
    loadStatus();
    const timer = window.setInterval(loadStatus, 300_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [subscriptions.health]);

  const value = useMemo<CatalogContextValue>(() => {
    const health = status
      ? {
          level: status.catalogStale ? ("stale" as const) : ("healthy" as const),
          catalogStale: status.catalogStale,
          catalogDegraded: false,
          sourceTotal: 0,
          freshSourceCount: 0,
          staleSourceCount: 0,
          failingSourceCount: 0,
          retryingSourceCount: 0,
          staleSources: [],
          pendingWebhookCount: 0,
          failedWebhookCount: 0,
          webhookStale: false,
          lastCompletedAuditAt: status.syncedAt,
        }
      : null;
    if (!payload) {
      return {
        ...loadingCatalog,
        syncedAt: status?.syncedAt ?? null,
        health,
      };
    }
    const hydrated = hydratePublishedEntries(payload.entries);
    return {
      ...hydrated,
      materialChanges: payload.recentChanges.length > 0
        ? payload.recentChanges
        : hydrated.entries
            .flatMap((entry) => entry.materialChanges)
            .sort((left, right) => right.occurredAt - left.occurredAt)
            .slice(0, 10),
      revision: payload.revision,
      syncedAt: status?.syncedAt ?? payload.syncedAt,
      health,
      loading: false,
      snapshot: false,
    };
  }, [payload, status]);

  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>;
}

const configuredConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
const convexUrl = absoluteHttpUrl(configuredConvexUrl);

export function CatalogProvider({ children }: { children: ReactNode }) {
  if (!convexUrl) {
    return (
      <main className="mx-auto flex min-h-screen w-full max-w-[760px] items-center px-5 py-16">
        <section role="alert" className="w-full border-y border-line py-8">
          <h1 className="font-display text-[28px] font-semibold">Catalog unavailable</h1>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">
            Akashic Computer requires a valid NEXT_PUBLIC_CONVEX_URL. No bundled catalog is used.
          </p>
        </section>
      </main>
    );
  }
  return <RemoteCatalogProvider>{children}</RemoteCatalogProvider>;
}

/**
 * Server-rendered entries for one page, served from Next.js ISR cache. Pages pass only
 * what they render (see CatalogListItem); the shared layout carries none, so a model
 * page's HTML holds its own entry rather than the whole catalog. The revision and sync
 * time stay out of static HTML so no-op syncs keep cached pages byte-identical.
 */
export function CatalogSnapshot({
  children,
  entries,
  recentChanges,
}: {
  children: ReactNode;
  entries: CatalogListItem[];
  recentChanges?: MaterialChange[];
}) {
  const value = useMemo<CatalogContextValue>(() => ({
    ...hydrateCatalogListItems(entries),
    materialChanges: recentChanges ?? [],
    revision: loadingCatalog.revision,
    syncedAt: null,
    health: null,
    loading: false,
    snapshot: true,
  }), [entries, recentChanges]);
  return <SnapshotContext.Provider value={value}>{children}</SnapshotContext.Provider>;
}

export function useCatalog() {
  const live = useContext(CatalogContext);
  const snapshot = useContext(SnapshotContext);
  const pathname = usePathname();
  const [fallback, setFallback] = useState<CachedCatalogPayload | null>(() => catalogCache);

  // If a server page could not reach Convex during SSR (so no SnapshotContext was mounted)
  // on a discovery route, recover by fetching the cached /api/catalog endpoint once.
  const shouldFallback = !snapshot && live?.loading && catalogSubscriptions(pathname).list && !needsClientCatalog(pathname);
  useEffect(() => {
    if (!shouldFallback || fallback) return;
    let active = true;
    void fetchCachedCatalog().then((data) => {
      if (active && data) setFallback(data);
    });
    return () => { active = false; };
  }, [shouldFallback, fallback]);

  if (!live) throw new Error("useCatalog must be used inside CatalogProvider");
  return useMemo(() => {
    if (snapshot) {
      // On ISR-backed routes (/, /models, /benchmarks), prefer the server snapshot directly
      // and layer in only the lightweight cached status (syncedAt + health) for the hero.
      return {
        ...snapshot,
        syncedAt: live.syncedAt ?? snapshot.syncedAt,
        health: live.health ?? snapshot.health,
      };
    }
    if (live.loading && fallback) {
      const hydrated = hydratePublishedEntries(fallback.entries);
      return {
        ...hydrated,
        materialChanges: fallback.recentChanges,
        revision: fallback.revision,
        syncedAt: live.syncedAt ?? fallback.syncedAt,
        health: live.health,
        loading: false,
        snapshot: false,
      };
    }
    return live;
  }, [live, snapshot, fallback]);
}

export function useCatalogEntry(
  slug: string,
  initial?: PublishedCatalogEntry | null,
): ModelEntry | null | undefined {
  const [fetched, setFetched] = useState<{ slug: string; entry: PublishedCatalogEntry | null | undefined }>(() => ({
    slug,
    entry: entryCache.has(slug) ? entryCache.get(slug) : undefined,
  }));

  // When the server already supplied an ISR-cached entry, skip client fetching entirely.
  useEffect(() => {
    if (initial !== undefined) return;
    if (entryCache.has(slug)) return;
    let active = true;
    void fetchCachedCatalogEntry(slug).then((entry) => {
      if (active) setFetched({ slug, entry });
    });
    return () => { active = false; };
  }, [slug, initial]);

  const result = initial !== undefined
    ? initial
    : fetched.slug === slug
      ? fetched.entry
      : entryCache.has(slug)
        ? entryCache.get(slug)
        : undefined;

  return useMemo(() => {
    if (result === undefined || result === null) return result;
    return hydratePublishedEntries([result]).entries[0] ?? null;
  }, [result]);
}
