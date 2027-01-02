import { afterEach, describe, expect, it, vi } from "vitest";

import { handleOAuthCallback } from "@/lib/auth/oauth-callback";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "raw-csrf" }) }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** The apex callback for a flow started on a custom domain, answered by the gateway with `code` and `status`. */
async function authErrorAfter(action: "login" | "link", status: number, code: string) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("NEXT_INTERNAL_API_URL", "http://gateway:8080");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ detail: "Refused", code: "forbidden", fields: [{ msg: "Refused", code }] }, { status })
    )
  );
  const state = `${btoa(JSON.stringify({ o: "https://cup.example.com", a: action, p: "discord" }))}.signature`;
  const response = await handleOAuthCallback(
    new Request(`https://owt.example/auth/callback?code=c&state=${encodeURIComponent(state)}`)
  );
  return new URL(response.headers.get("location")!).searchParams.get("auth_error");
}

describe("handleOAuthCallback on a domain identity-svc refuses", () => {
  it.each(["login", "link"] as const)("says sign-in is not allowed from that domain (%s)", async (action) => {
    expect(await authErrorAfter(action, 403, "custom_domain_unreviewed")).toBe("invalid_origin");
  });

  it("keeps the generic failure for any other refusal", async () => {
    expect(await authErrorAfter("login", 403, "account_inactive")).toBe("exchange_failed");
  });
});
