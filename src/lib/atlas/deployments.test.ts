import { describe, expect, it } from "vitest";
import { computerSchema, computerTemplates } from "./deployments";
describe("computer templates", () => {
  it.each(Object.entries(computerTemplates))("%s names a hardware class without observed memory or timestamps", (_, template) => {
    expect(computerSchema.parse(template)).toEqual(template);
    expect(template.source).toBe("template");
    expect(template.observedAt).toBeUndefined();
    for (const pool of template.pools)
      expect(pool).toEqual({ id: pool.id, label: pool.label, kind: pool.kind, deviceIds: pool.deviceIds });
  });
});
