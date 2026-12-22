import type { RecapCatalog, RecapSeason } from "@/types/recap.types";

// Moscow is UTC+3 all year; the whole recap is cut on its calendar.
const MSK_HOURS = 3;

/** Dec 20 00:00 MSK of the recap's year. */
export function campaignStart(year: number): number {
  return Date.UTC(year, 11, 20, -MSK_HOURS);
}

/** The first instant after Jan 31 of the following year, Moscow time: Feb 1 00:00 MSK. */
export function campaignEnd(year: number): number {
  return Date.UTC(year + 1, 1, 1, -MSK_HOURS);
}

/** Preview is the admins' proofing phase; the server withholds it, and so does the UI, from everyone else. */
function visible(catalog: RecapCatalog, season: RecapSeason): boolean {
  return season.phase !== "preview" || catalog.admin;
}

export function personalHref(year: number): string {
  return `/recap/${year}`;
}

export function communityHref(year: number, scopeId: string): string {
  return `/recap/${year}?scope=${encodeURIComponent(scopeId)}&community=1`;
}

/**
 * The story the account menu advertises: the newest of the viewer's own that is
 * inside its campaign, Dec 20 through Jan 31 Moscow time inclusive. An admin's
 * preview is exempt from the start (it is the proofing phase), not from the end.
 */
export function menuSeason(catalog: RecapCatalog | undefined, now: number): RecapSeason | null {
  if (!catalog) return null;
  return (
    catalog.years.find(
      (season) =>
        season.personal &&
        visible(catalog, season) &&
        now < campaignEnd(season.year) &&
        (season.phase === "preview" || now >= campaignStart(season.year))
    ) ?? null
  );
}

/** The next instant `menuSeason` can change its answer, so an open menu can retire the card on time. */
export function nextCampaignChange(catalog: RecapCatalog | undefined, now: number): number | null {
  if (!catalog) return null;
  const edges = catalog.years
    .filter((season) => season.personal && visible(catalog, season))
    .flatMap((season) =>
      season.phase === "preview"
        ? [campaignEnd(season.year)]
        : [campaignStart(season.year), campaignEnd(season.year)]
    )
    .filter((edge) => edge > now);
  return edges.length ? Math.min(...edges) : null;
}

/**
 * Every opened year the viewer has a story of their own for, newest first. A preview stays out: admins
 * reach it from the account menu only, so it does not surface on every profile and community page.
 */
export function archiveSeasons(catalog: RecapCatalog | undefined): RecapSeason[] {
  return catalog
    ? catalog.years.filter((season) => season.personal && season.phase !== "preview")
    : [];
}

/** The newest opened recap that covers this community, with its page. Previews stay in the menu. */
export function communityEntry(
  catalog: RecapCatalog | undefined,
  workspaceId: number
): { season: RecapSeason; href: string } | null {
  if (!catalog) return null;
  const scopeId = String(workspaceId);
  const season = catalog.years.find(
    (candidate) =>
      candidate.phase !== "preview" && candidate.scopes.some((scope) => scope.id === scopeId)
  );
  return season ? { season, href: communityHref(season.year, scopeId) } : null;
}
