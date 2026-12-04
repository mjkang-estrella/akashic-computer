import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/workspace" }));
vi.mock("convex/react", async (original) => ({
  ...(await original<typeof import("convex/react")>()),
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
}));
vi.mock("@convex-dev/auth/react", async (original) => ({
  ...(await original<typeof import("@convex-dev/auth/react")>()),
  useAuthActions: () => ({ signOut: async () => {} }),
}));

async function render(flag: string) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://example.convex.cloud");
  vi.stubEnv("NEXT_PUBLIC_CONNECTED_WORKSPACE", flag);
  vi.stubEnv("NEXT_PUBLIC_DEPLOYMENT_COMPARISON", "false");
  const { WorkspaceShell } = await import("./WorkspaceShell");
  return renderToStaticMarkup(createElement(WorkspaceShell, null, "account-only content"));
}
afterEach(() => vi.unstubAllEnvs());

it("hides account features when the connected workspace flag is off", async () => {
  const enabled = await render("true");
  expect(enabled).toContain("account-only content");
  expect(enabled).toContain("Sign in");
  const disabled = await render("false");
  expect(disabled).toContain("Account service unavailable");
  expect(disabled).not.toContain("account-only content");
  expect(disabled).not.toContain("Sign in");
});
