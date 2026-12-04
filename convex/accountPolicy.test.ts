import { afterEach, describe, expect, it, vi } from "vitest";
import type { Doc } from "./_generated/dataModel";
import { accountAllowed, accountIsAdmin, githubAccountAllowed } from "./accountPolicy";

const github = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock("@auth/core/providers/github", async (original) => {
  const actual = await original<typeof import("@auth/core/providers/github")>();
  return {
    default: (options: Parameters<typeof actual.default>[0]) => {
      github.options.push(options);
      return actual.default(options);
    },
  };
});

const OWNER = "54899956";
const account = (fields: Partial<Doc<"accountOwners">> = {}) =>
  ({ githubId: OWNER, ...fields }) as Doc<"accountOwners">;
function access(mode: string | undefined, allowed: string | undefined) {
  vi.stubEnv("WORKSPACE_ACCESS_MODE", mode);
  vi.stubEnv("ALLOWED_GITHUB_USER_ID", allowed);
}
afterEach(() => vi.unstubAllEnvs());

describe("account access policy", () => {
  it.each([undefined, ""])("admits nobody in single-owner mode when the owner ID is %j", (allowed) => {
    access(undefined, allowed);
    for (const id of [OWNER, "1", "", "undefined"]) expect(githubAccountAllowed(id)).toBe(false);
    expect(accountAllowed(account())).toBe(false);
  });
  it("admits only the configured owner in single-owner mode", () => {
    access("single_owner", OWNER);
    expect(githubAccountAllowed(OWNER)).toBe(true);
    expect(githubAccountAllowed("99999999")).toBe(false);
    expect(accountAllowed(account({ githubId: "99999999" }))).toBe(false);
    expect(accountAllowed(null)).toBe(false);
  });
  it("admits any numeric GitHub ID, and nothing else, when public signup is enabled", () => {
    access("github", OWNER);
    expect(githubAccountAllowed("99999999")).toBe(true);
    for (const id of ["", "octocat", "12a", " 12", "12\n"]) expect(githubAccountAllowed(id)).toBe(false);
  });
  it("rejects a suspended account in either mode", () => {
    for (const mode of ["single_owner", "github"]) {
      access(mode, OWNER);
      expect(accountAllowed(account({ status: "active" }))).toBe(true);
      expect(accountAllowed(account({ status: "suspended" }))).toBe(false);
    }
  });
  it("makes an account without a role an administrator only when it is the configured owner", () => {
    access("github", OWNER);
    expect(accountIsAdmin(account())).toBe(true);
    expect(accountIsAdmin(account({ githubId: "99999999" }))).toBe(false);
    expect(accountIsAdmin(account({ role: "member" }))).toBe(false);
    expect(accountIsAdmin(account({ role: "admin", status: "suspended" }))).toBe(false);
    access("github", undefined);
    expect(accountIsAdmin(account())).toBe(false);
  });
});

it("GitHub sign-in requests identity scopes only, never repository access", async () => {
  const { GITHUB_OAUTH_SCOPE } = await import("./auth");
  expect(GITHUB_OAUTH_SCOPE.split(" ")).toEqual(["read:user", "user:email"]);
  expect(github.options).toEqual([
    expect.objectContaining({ authorization: { params: { scope: GITHUB_OAUTH_SCOPE } } }),
  ]);
});
