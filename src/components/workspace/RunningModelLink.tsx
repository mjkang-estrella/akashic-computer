"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { connectedWorkspaceEnabled } from "../AccountControl";
import { hasConvex } from "../AppProviders";

// Matches 150s controller heartbeat with 2x tolerance so one delayed heartbeat never flaps offline.
export const CONNECTOR_FRESHNESS_MS = 300_000;

export interface OnlineDeployment {
  id: string;
  model: string;
  lastSeenAt: number;
}

const emptyDeployments = new Map<string, OnlineDeployment>();

/** Single subscription for all online deployments of the signed-in user (replaces N per-row queries). */
function useLiveOnlineDeployments(): Map<string, OnlineDeployment> {
  const { isAuthenticated } = useConvexAuth();
  const rows = useQuery(
    api.workspace.onlineDeployments,
    isAuthenticated && connectedWorkspaceEnabled ? {} : "skip",
  );
  return useMemo(() => {
    if (!rows || rows.length === 0) return emptyDeployments;
    return new Map(
      rows.map((row) => [row.repo, { id: row.id, model: row.model, lastSeenAt: row.lastSeenAt }]),
    );
  }, [rows]);
}

export const useOnlineDeployments: () => Map<string, OnlineDeployment> = hasConvex
  ? useLiveOnlineDeployments
  : () => emptyDeployments;

function RunningModelBadge({ result }: { result: OnlineDeployment | null | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  const hasResult = !!result;
  useEffect(() => {
    if (!hasResult) return;
    const initial = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => { clearTimeout(initial); clearInterval(timer); };
  }, [hasResult]);
  return result && now - result.lastSeenAt < CONNECTOR_FRESHNESS_MS ? (
    <Link
      href={`/workspace?deployment=${result.id}`}
      className="inline-block rounded-[7px] border border-line px-3 py-2 text-[13px] font-semibold"
    >
      Use running model
    </Link>
  ) : null;
}

function StandaloneRunningModelLink({ repo }: { repo: string }) {
  const { isAuthenticated } = useConvexAuth();
  const result = useQuery(
    api.workspace.runningDeployment,
    isAuthenticated && connectedWorkspaceEnabled ? { repo } : "skip",
  );
  return <RunningModelBadge result={result} />;
}

export function RunningModelLink({
  repo,
  deployment,
}: {
  repo: string;
  /** When supplied by the parent page (via useOnlineDeployments), avoids a per-row query. */
  deployment?: OnlineDeployment | null;
}) {
  if (deployment !== undefined) return <RunningModelBadge result={deployment} />;
  return hasConvex ? <StandaloneRunningModelLink repo={repo} /> : null;
}
