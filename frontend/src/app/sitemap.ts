import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { unstable_cache } from "next/cache";
import { GUIDE_IDS, guideGroups } from "@/app/(site)/docs/nav";
import userService from "@/services/user.service";
import { SortDirection, type PaginatedResponse } from "@/types/pagination.types";
import type { Tournament } from "@/types/tournament.types";
import type { WorkspaceListItem } from "@/types/workspace.types";
import { readPublic } from "@/lib/api/public";
import { resolveSiteMetadata } from "@/lib/site/metadata";
import { getPlayerSlug } from "@/lib/player";

// This route is fully dynamic without a segment export: `resolveSiteMetadata()`
// and the workspace lookup below both read `headers()` (a request-time API, which
// opts a sitemap out of build-time caching) so the URLs/entries reflect the
// current tenant host on every request. The expensive part, the lists of
// `readListed`, is NOT re-run per request: it's wrapped in `unstable_cache` keyed
// by workspace id and revalidated once every 24h. NOTE: the server caps "every
// row" at 10,000 players and 500 tournaments, so one sitemap stays far below the
// 50k URLs a file may hold; past those caps the oldest tournaments and the newest
// players would be missing.

/** Path slugs, not rows: this is what the Data Cache stores. */
interface Listed {
  players: string[];
  tournaments: string[];
  communities: string[];
}

// Must NOT call headers()/cookies() — Next.js forbids dynamic APIs inside
// unstable_cache. The workspace id is passed in explicitly by the caller
// instead of being resolved from ambient request state. Without one (the
// platform host) the reads name every community, or the API refuses them.
async function readListed(workspaceId: string | null): Promise<Listed> {
  const scope = workspaceId ?? "all";
  const [players, tournaments, communities] = await Promise.all([
    userService.getAll(
      { page: 1, per_page: -1, sort: "id", order: SortDirection.asc, query: "", fields: [], entities: [] },
      { workspaceId: scope }
    ),
    readPublic<PaginatedResponse<Tournament>>("/api/v1/tournaments", {
      workspace_id: scope,
      page: 1,
      per_page: -1,
      sort: "id",
      order: "desc"
    }),
    // A community's own host has no community pages.
    workspaceId ? [] : readPublic<WorkspaceListItem[]>("/api/v1/workspaces", { scope: "public" })
  ]);
  return {
    players: players.results.map((player) => getPlayerSlug(player.name)),
    tournaments: tournaments.results.map((tournament) => tournament.slug),
    communities: communities.map((community) => community.slug)
  };
}

// A failed read throws through the cache, so it is never stored: this request
// gets the static entries and the next one asks again.
async function getListed(workspaceId: string | null): Promise<Listed> {
  try {
    return await unstable_cache(() => readListed(workspaceId), ["sitemap", workspaceId ?? "all"], {
      revalidate: 86400
    })();
  } catch {
    return { players: [], tournaments: [], communities: [] };
  }
}

/** The help centre: its index, each guide and every article (the gateway's API reference is not a page of ours). */
const DOC_PATHS = [
  "/docs",
  ...GUIDE_IDS.flatMap((guide) => [
    `/docs/${guide}`,
    ...guideGroups(guide, "en").flatMap((group) =>
      group.items.filter((item) => !item.bypassNext).map((item) => item.href)
    )
  ])
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const metadata = await resolveSiteMetadata();
  const workspaceId = (await headers()).get("x-owt-workspace-id");
  const listed = await getListed(workspaceId);

  const entries = (
    paths: string[],
    changeFrequency: "daily" | "weekly" | "monthly",
    priority: number
  ): MetadataRoute.Sitemap =>
    paths.map((path) => ({ url: new URL(path, metadata.origin).toString(), changeFrequency, priority }));
  // Encoded: a player's name may hold "?" or "&".
  const under = (section: string, slugs: string[]) => slugs.map((slug) => `/${section}/${encodeURIComponent(slug)}`);

  return [
    ...entries(["/"], "daily", 1),
    ...entries(["/tournaments", "/encounters", "/users", "/statistics", "/achievements", "/balancer/mix"], "daily", 0.8),
    ...entries(workspaceId ? [] : ["/communities"], "daily", 0.8),
    ...entries(under("tournaments", listed.tournaments), "daily", 0.7),
    ...entries(under("workspace", listed.communities), "weekly", 0.7),
    ...entries(under("users", listed.players), "weekly", 0.6),
    ...entries(DOC_PATHS, "monthly", 0.5)
  ];
}
