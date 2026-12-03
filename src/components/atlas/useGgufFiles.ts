"use client";

import { useMemo, useState } from "react";
import { useQueries } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { type GgufFile } from "@/lib/atlas/ggufFiles";
import { firstManifestRequest, ggufManifestState, manifestRequestKey, type ManifestPage, type ManifestRequest } from "@/lib/atlas/ggufManifest";
import { hasConvex } from "../AppProviders";

type FilesByRepo = Record<string, GgufFile[]>;

const noFiles: FilesByRepo = {};

/**
 * Uses server-cached GGUF manifests when provided (zero Convex queries on model pages),
 * falling back to live queries only when server manifests were not supplied.
 */
function useLiveGgufFiles(repos: string[], initial?: FilesByRepo): FilesByRepo {
  const [pages, setPages] = useState<ManifestRequest[]>([]);
  const key = JSON.stringify(initial !== undefined ? [] : repos);
  const queries = useMemo(() => {
    const activeRepos = new Set<string>(JSON.parse(key));
    if (activeRepos.size === 0) return {};
    const requests = [...activeRepos].map(firstManifestRequest).concat(pages.filter((page) => activeRepos.has(page.repo)));
    return Object.fromEntries(requests.map((args) => [manifestRequestKey(args), { query: api.artifactBuilds.list, args: { ...args } }]));
  }, [key, pages]);
  const results = useQueries(queries);
  if (initial !== undefined) return initial;
  const state = ggufManifestState(repos, results as Record<string, ManifestPage | Error | undefined>);
  const requestedPages = JSON.stringify(state.requests.filter((request) => request.paginationOpts.cursor !== null));
  // Reconcile subscriptions when a live page reveals the next cursor or a new revision.
  if (JSON.stringify(pages) !== requestedPages) setPages(JSON.parse(requestedPages));
  return state.files;
}

// Without a Convex client there is no provider to query; rows keep their repository estimate.
export const useGgufFiles: (repos: string[], initial?: FilesByRepo) => FilesByRepo = hasConvex
  ? useLiveGgufFiles
  : (_repos, initial) => initial ?? noFiles;
