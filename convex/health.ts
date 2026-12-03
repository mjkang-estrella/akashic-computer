import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { v } from "convex/values";
import {
  summarizeSourceHealth,
  WEBHOOK_FRESHNESS_MS,
} from "../src/lib/atlas/catalogHealth";

const alertKind = v.union(
  v.literal("webhook_stale"),
  v.literal("catalog_degraded"),
  v.literal("catalog_stale"),
);
type HealthKind = "webhook_stale" | "catalog_degraded" | "catalog_stale";
type HealthTransition = { kind: HealthKind; message: string };
type HealthResult = { activated: HealthTransition[]; resolved: HealthTransition[] };
const healthTransition = v.object({ kind: alertKind, message: v.string() });
const healthResult = v.object({
  activated: v.array(healthTransition),
  resolved: v.array(healthTransition),
});

async function applyHealthChecks(
  ctx: MutationCtx,
  checks: Array<{ kind: HealthKind; stale: boolean; message: string }>,
  now: number,
): Promise<HealthResult> {
  const activated: HealthTransition[] = [];
  const resolved: HealthTransition[] = [];
  for (const check of checks) {
    const existing = await ctx.db
      .query("catalogHealthAlerts")
      .withIndex("by_kind", (q) => q.eq("kind", check.kind))
      .first();
    if (!existing) {
      await ctx.db.insert("catalogHealthAlerts", {
        kind: check.kind,
        active: check.stale,
        message: check.message,
        firstDetectedAt: now,
        lastCheckedAt: now,
        resolvedAt: check.stale ? undefined : now,
        deliveryPending: check.stale ? true : undefined,
      });
      if (check.stale) activated.push({ kind: check.kind, message: check.message });
      continue;
    }
    // A transition stays pending until its notification is acknowledged, so one that
    // was never delivered is reported again for the current state.
    const undelivered = existing.deliveryPending === true;
    if (check.stale) {
      const nextDeliveryPending = !existing.active || undelivered ? true : undefined;
      if (
        !existing.active ||
        existing.message !== check.message ||
        existing.deliveryPending !== nextDeliveryPending
      ) {
        await ctx.db.patch(existing._id, {
          active: true,
          message: check.message,
          firstDetectedAt: existing.active ? existing.firstDetectedAt : now,
          lastCheckedAt: now,
          resolvedAt: undefined,
          deliveryPending: nextDeliveryPending,
        });
      }
      if (!existing.active || undelivered) activated.push({ kind: check.kind, message: check.message });
    } else {
      const nextDeliveryPending = existing.active || undelivered ? true : undefined;
      if (
        existing.active ||
        existing.message !== check.message ||
        existing.deliveryPending !== nextDeliveryPending
      ) {
        await ctx.db.patch(existing._id, {
          active: false,
          message: check.message,
          lastCheckedAt: now,
          resolvedAt: existing.active ? now : existing.resolvedAt,
          deliveryPending: nextDeliveryPending,
        });
      }
      if (existing.active || undelivered) resolved.push({ kind: check.kind, message: check.message });
    }
  }
  return { activated, resolved };
}

export const recordHealth = internalMutation({
  args: {
    checks: v.array(v.object({ kind: alertKind, stale: v.boolean(), message: v.string() })),
    now: v.number(),
  },
  returns: healthResult,
  handler: async (ctx, args) => applyHealthChecks(ctx, args.checks, args.now),
});

export const markDelivered = internalMutation({
  args: { kind: alertKind, active: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const alert = await ctx.db
      .query("catalogHealthAlerts")
      .withIndex("by_kind", (q) => q.eq("kind", args.kind))
      .first();
    // An overlapping check may have recorded the opposite transition since this one was
    // sent; that newer transition still has its own notification to deliver.
    if (alert && alert.active === args.active) await ctx.db.patch(alert._id, { deliveryPending: undefined });
    return null;
  },
});

async function sendAlert(message: string): Promise<void> {
  const target = process.env.CATALOG_ALERT_WEBHOOK_URL;
  if (!target) {
    console.error(message);
    return;
  }
  const response = await fetch(target, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: message, content: message }),
  });
  if (!response.ok) throw new Error(`Catalog alert delivery failed: ${response.status}`);
}

export const deliverAlerts = internalAction({
  args: healthResult,
  returns: healthResult,
  handler: async (ctx, result): Promise<HealthResult> => {
    const failures: unknown[] = [];
    const deliver = async (alert: HealthTransition, text: string, active: boolean) => {
      try {
        await sendAlert(text);
        await ctx.runMutation(internal.health.markDelivered, { kind: alert.kind, active });
      } catch (error) {
        failures.push(error);
      }
    };
    for (const alert of result.activated) await deliver(alert, `[Akashic] ${alert.message}`, true);
    for (const alert of result.resolved) await deliver(alert, `[Akashic resolved] ${alert.message}`, false);
    if (failures.length > 0) throw failures[0];
    return result;
  },
});

/**
 * Cron entrypoint: evaluates health in a single mutation and schedules an action only
 * when an alert transition or pending delivery actually needs to be sent.
 */
export const evaluateCatalogHealth = internalMutation({
  args: {},
  returns: healthResult,
  handler: async (ctx) => {
    const now = Date.now();
    const [sources, pendingWebhooks] = await Promise.all([
      ctx.db
        .query("monitoredSources")
        .withIndex("by_enabled", (q) => q.eq("enabled", true))
        .take(100),
      ctx.db
        .query("webhookEvents")
        .withIndex("by_status_and_received", (q) => q.eq("status", "pending"))
        .order("asc")
        .take(1),
    ]);
    const sourceHealth = summarizeSourceHealth(sources, now);
    const oldestPendingAt = pendingWebhooks[0]?.receivedAt ?? null;
    const webhookStale = oldestPendingAt !== null && now - oldestPendingAt > WEBHOOK_FRESHNESS_MS;
    const result = await applyHealthChecks(
      ctx,
      [
        {
          kind: "webhook_stale",
          stale: webhookStale,
          message: webhookStale
            ? "Akashic catalog webhook processing has been pending for more than 10 minutes."
            : "Akashic catalog webhook processing is healthy.",
        },
        {
          kind: "catalog_degraded",
          stale: sourceHealth.level === "degraded",
          message: sourceHealth.level === "degraded"
            ? `Akashic catalog is current for ${sourceHealth.fresh} of ${sourceHealth.total} sources; ${sourceHealth.stale} source refreshes are delayed.`
            : "Akashic catalog has no delayed source refreshes.",
        },
        {
          kind: "catalog_stale",
          stale: sourceHealth.level === "stale",
          message: sourceHealth.level === "stale"
            ? "Akashic catalog has no current Hugging Face sources."
            : "Akashic catalog has current Hugging Face source data.",
        },
      ],
      now,
    );
    if (result.activated.length > 0 || result.resolved.length > 0) {
      await ctx.scheduler.runAfter(0, internal.health.deliverAlerts, result);
    }
    return result;
  },
});

export const checkCatalogHealth = internalAction({
  args: {},
  returns: healthResult,
  handler: async (ctx): Promise<HealthResult> => {
    const now = Date.now();
    const status = await ctx.runQuery(api.catalog.healthSummary, { now });
    const result: HealthResult = await ctx.runMutation(internal.health.recordHealth, {
      now,
      checks: [
        {
          kind: "webhook_stale",
          stale: status.webhookStale,
          message: status.webhookStale
            ? "Akashic catalog webhook processing has been pending for more than 10 minutes."
            : "Akashic catalog webhook processing is healthy.",
        },
        {
          kind: "catalog_degraded",
          stale: status.level === "degraded",
          message: status.level === "degraded"
            ? `Akashic catalog is current for ${status.freshSourceCount} of ${status.sourceTotal} sources; ${status.staleSourceCount} source refreshes are delayed.`
            : "Akashic catalog has no delayed source refreshes.",
        },
        {
          kind: "catalog_stale",
          stale: status.level === "stale",
          message: status.level === "stale"
            ? "Akashic catalog has no current Hugging Face sources."
            : "Akashic catalog has current Hugging Face source data.",
        },
      ],
    });
    if (result.activated.length === 0 && result.resolved.length === 0) return result;
    return await ctx.runAction(internal.health.deliverAlerts, result);
  },
});
