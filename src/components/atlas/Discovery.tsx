"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import type { TimelineRelease } from "@/lib/atlas/home";
import { FamilyLogo } from "./FamilyLogo";

const key = "akashic:following";
let temporary: string | undefined;
function read() {
  try {
    return temporary ?? localStorage.getItem(key) ?? "";
  } catch {
    return temporary ?? "";
  }
}
function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener(key, refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener(key, refresh);
  };
}
export function useFollowing() {
  const list = useSyncExternalStore(subscribe, read, () => "");
  return new Set(list.split("\n").filter(Boolean));
}

export function Follow({ id, name }: { id: string; name: string }) {
  const following = useFollowing();
  const active = following.has(id);
  function toggle() {
    if (active) following.delete(id);
    else following.add(id);
    const value = [...following].join("\n");
    try {
      localStorage.setItem(key, value);
      temporary = undefined;
    } catch {
      temporary = value;
    }
    window.dispatchEvent(new Event(key));
  }
  return (
    <button
      type="button"
      className="follow"
      onClick={toggle}
      aria-pressed={active}
      aria-label={`Follow ${name}`}
      title="Save in this browser"
    >
      {active ? "✓ Following" : "+ Follow"}
    </button>
  );
}

export function familyUrl(id: string) {
  return `/families/${encodeURIComponent(id)}`;
}

const date = new Intl.DateTimeFormat("en", {
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

export function ReleaseFeed({
  releases,
  family = false,
  formats,
}: {
  releases: TimelineRelease[];
  family?: boolean;
  formats?: Record<string, string[]>;
}) {
  const [limit, setLimit] = useState(10);
  return (
    <>
      {releases.slice(0, limit).map((release, index) => {
        const first = release.sizes[0];
        const weights = [...new Set(release.sizes.flatMap((size) => formats?.[size.slug] ?? []))];
        const day = date.format(release.releasedAt);
        return (
          <div key={release.key}>
            {(!index || day !== date.format(releases[index - 1].releasedAt)) && (
              <h3 className="feed-date">{day}</h3>
            )}
            <div className="release-row">
              {!family && (
                <FamilyLogo familyId={release.familyId} familyName={release.familyName} size={32} />
              )}
              <div className="min-w-0 flex-1">
                <Link
                  className="font-display text-[18px] font-semibold leading-tight hover:underline"
                  prefetch={false}
                  aria-label={`Open ${release.name} ${first.label}`}
                  href={`/models/${first.slug}`}
                >
                  {release.name}
                </Link>
                {!family && (
                  <div className="mt-1 text-xs text-muted">
                    {release.vendor} ·{" "}
                    <Link className="text-meta hover:underline" href={familyUrl(release.familyId)}>
                      {release.familyName}
                    </Link>
                  </div>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {release.sizes.map((size) => (
                    <Link
                      key={size.slug}
                      prefetch={false}
                      className="size-link"
                      href={`/models/${size.slug}`}
                    >
                      {size.label}
                      {family && size.score !== null && (
                        <span className="text-meta"> · {size.score.toFixed(1)} AA</span>
                      )}
                    </Link>
                  ))}
                  {weights.length > 0 && (
                    <span title={weights.join(", ")} className="text-[11px] font-mono text-muted">
                      {weights.slice(0, 4).join(" · ")}
                      {weights.length > 4 ? " +" + (weights.length - 4) : ""}
                    </span>
                  )}
                </div>
              </div>
              {!family && <Follow id={release.familyId} name={release.familyName} />}
            </div>
          </div>
        );
      })}
      {releases.length > limit && (
        <button
          className="w-full py-4 text-sm font-semibold text-meta hover:underline"
          onClick={() => setLimit(limit + 15)}
        >
          Show older releases ↓
        </button>
      )}
    </>
  );
}
