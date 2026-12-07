/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.*s");

it("adopts a monitored source that predates ownerKey instead of inserting a second row", async () => {
  const t = convexTest(schema, modules);
  await t.run((ctx) =>
    ctx.db.insert("monitoredSources", {
      owner: "Qwen",
      displayName: "Old Qwen",
      role: "creator",
      enabled: true,
      familyIds: ["qwen"],
    }),
  );
  await t.mutation(internal.sourceConfigSync.syncSources, {});
  const qwen = () =>
    t.run((ctx) => ctx.db.query("monitoredSources").withIndex("by_owner", (q) => q.eq("owner", "Qwen")).take(5));
  expect(await qwen()).toMatchObject([{ ownerKey: "qwen", displayName: "Qwen" }]);
  await t.mutation(internal.sourceConfigSync.syncSources, {});
  expect(await qwen()).toHaveLength(1);
});
