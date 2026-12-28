import { beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({
  workspaceId: null as string | null,
  failing: false,
  calls: [] as { path: string; query: Record<string, unknown> }[],
  cache: new Map<string, unknown>()
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(reads.workspaceId ? { "x-owt-workspace-id": reads.workspaceId } : {})
}));
// Next's rule: a value that resolved is stored, a throw is not.
vi.mock("next/cache", () => ({
  unstable_cache: (load: () => Promise<unknown>, key: string[]) => async () => {
    const id = key.join("/");
    if (!reads.cache.has(id)) reads.cache.set(id, await load());
    return reads.cache.get(id);
  }
}));
vi.mock("@/lib/site/metadata", () => ({ resolveSiteMetadata: async () => ({ origin: "https://owt.test" }) }));
vi.mock("@/lib/api/fetch", () => ({
  apiFetch: async (path: string, options: { query: Record<string, unknown> }) => {
    reads.calls.push({ path, query: options.query });
    if (reads.failing && path === "/api/v1/users") throw new Error("422");
    if (path === "/api/v1/users") return Response.json({ results: [{ name: "Ana#2130" }, { name: "??#77" }] });
    if (path === "/api/v1/tournaments") return Response.json({ results: [{ slug: "winter-cup" }] });
    return Response.json([{ slug: "anak" }]);
  }
}));

import sitemap from "./sitemap";

const paths = async () => (await sitemap()).map((entry) => entry.url.replace("https://owt.test", ""));

beforeEach(() => {
  reads.workspaceId = null;
  reads.failing = false;
  reads.calls = [];
  reads.cache.clear();
});

describe("sitemap", () => {
  it("lists every community's players and tournaments, the communities and the help articles on the platform host", async () => {
    const listed = await paths();

    expect(listed).toEqual(
      expect.arrayContaining([
        "/",
        "/communities",
        "/tournaments/winter-cup",
        "/workspace/anak",
        "/users/Ana-2130",
        "/users/%3F%3F-77",
        "/docs/players",
        "/docs/players/quickstart"
      ])
    );
    expect(listed).not.toContain("/api/docs");
    expect(new Set(listed).size).toBe(listed.length);
    for (const { path, query } of reads.calls.filter((call) => call.path !== "/api/v1/workspaces")) {
      expect(query, path).toMatchObject({ workspace_id: "all", per_page: -1 });
    }
  });

  it("keeps a community's own host to that community", async () => {
    reads.workspaceId = "9";
    const listed = await paths();

    expect(listed).toContain("/tournaments/winter-cup");
    expect(listed.filter((path) => path === "/communities" || path.startsWith("/workspace/"))).toEqual([]);
    expect(reads.calls.map((call) => call.query.workspace_id)).toEqual(["9", "9"]);
  });

  it("ships the static entries when a read fails, and asks again on the next request", async () => {
    reads.failing = true;
    const failed = await paths();
    expect(failed).toContain("/tournaments");
    expect(failed.filter((path) => path.startsWith("/users/") || path.startsWith("/tournaments/"))).toEqual([]);

    reads.failing = false;
    expect(await paths()).toContain("/users/Ana-2130");
  });
});
