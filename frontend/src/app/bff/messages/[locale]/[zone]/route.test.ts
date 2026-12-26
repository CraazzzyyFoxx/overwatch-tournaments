import { describe, expect, it } from "vitest";

import { zoneBundle } from "@/i18n/bundle";

import { GET } from "./route";

const get = (locale: string, zone: string, version: string) =>
  GET(new Request(`https://owt.test/bff/messages/${locale}/${zone}?v=${version}`), {
    params: Promise.resolve({ locale, zone })
  });

describe("GET /bff/messages/{locale}/{zone}", () => {
  it("is kept for good under the hash of its content", async () => {
    const { version } = await zoneBundle("ru", "web");
    const response = await get("ru", "web", version);

    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(Object.keys(await response.json())).toContain("achievements");
  });

  it("answers an address from before a release with today's texts, unremembered", async () => {
    const response = await get("ru", "web", "stale");

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("knows only the app's languages and zones", async () => {
    expect((await get("de", "web", "1")).status).toBe(404);
    expect((await get("ru", "toString", "1")).status).toBe(404);
  });
});
