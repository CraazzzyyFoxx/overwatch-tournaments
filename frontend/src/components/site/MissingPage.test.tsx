import { beforeEach, describe, expect, it, vi } from "vitest";

import { SignInRenewal } from "@/components/auth/SignInRenewal";
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE } from "@/lib/auth/cookie-names";

import { MissingPage } from "./MissingPage";

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) })
}));

const accessToken = (secondsLeft: number) =>
  `header.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + secondsLeft }))}.signature`;

beforeEach(() => jar.clear());

describe("MissingPage", () => {
  it.each([
    ["a guest", []],
    ["a visitor the server read the page as", [[ACCESS_TOKEN_COOKIE, accessToken(600)], [REFRESH_TOKEN_COOKIE, "r"]]],
    ["a visitor with nothing left to renew", [[ACCESS_TOKEN_COOKIE, accessToken(-5)]]]
  ])("is the not-found page for %s", async (_, cookies) => {
    cookies.forEach(([name, value]) => jar.set(name, value));

    await expect(MissingPage({ skeleton: "Loading" })).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  });

  it.each([
    ["is gone", [[REFRESH_TOKEN_COOKIE, "r"]]],
    ["has just expired", [[ACCESS_TOKEN_COOKIE, accessToken(-5)], [REFRESH_TOKEN_COOKIE, "r"]]]
  ])("renews the sign-in of a visitor whose access token %s, behind the page's skeleton", async (_, cookies) => {
    cookies.forEach(([name, value]) => jar.set(name, value));

    expect(await MissingPage({ skeleton: "Loading" })).toMatchObject({ type: SignInRenewal, props: { skeleton: "Loading" } });
  });
});
