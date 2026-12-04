import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "reconcile Hugging Face catalog",
  { hourUTC: 3, minuteUTC: 30 },
  internal.sync.startDailyAudit,
  {},
);

crons.interval(
  "synchronize official vLLM recipes",
  { hours: 6 },
  internal.deploymentRecipeSync.syncVllm,
  {},
);

// Daily rather than every few hours: the cookbook lives in the much larger SGLang monorepo.
crons.daily(
  "synchronize official SGLang recipes",
  { hourUTC: 4, minuteUTC: 15 },
  internal.deploymentRecipeSync.syncSglang,
  {},
);

crons.hourly(
  "check catalog synchronization health",
  { minuteUTC: 10 },
  internal.health.evaluateCatalogHealth,
  {},
);

crons.hourly(
  "revalidate cached catalog list pages",
  { minuteUTC: 45 },
  internal.siteRevalidation.scheduleFlushIfPending,
  { includeListWide: true },
);

crons.interval(
  "recover stalled catalog webhooks",
  { minutes: 30 },
  internal.sync.recoverStalledWebhooks,
  {},
);

export default crons;
