import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { RunningModelLink } from "./RunningModelLink";
import { CONNECTOR_FRESHNESS_MS, isConnectorFresh } from "./connectorFreshness";

afterEach(() => vi.useRealTimers());

it("treats a controller as connected for less than five minutes after its last heartbeat", () => {
  expect(CONNECTOR_FRESHNESS_MS).toBe(300_000);
  expect(isConnectorFresh(1_000, 1_000 + CONNECTOR_FRESHNESS_MS - 1)).toBe(true);
  expect(isConnectorFresh(1_000, 1_000 + CONNECTOR_FRESHNESS_MS)).toBe(false);
});

it("offers the running model only while its controller's heartbeat is recent", () => {
  const now = 1_700_000_000_000;
  vi.useFakeTimers({ now });
  const link = (deployment: { lastSeenAt: number } | null) => renderToStaticMarkup(createElement(RunningModelLink, {
    repo: "Qwen/model", deployment: deployment && { id: "deployment", model: "model", ...deployment },
  }));
  expect(link({ lastSeenAt: now - CONNECTOR_FRESHNESS_MS + 1 })).toContain("Use running model");
  expect(link({ lastSeenAt: now - CONNECTOR_FRESHNESS_MS })).toBe("");
  expect(link(null)).toBe("");
});
