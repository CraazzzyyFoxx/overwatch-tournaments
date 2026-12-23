import { getTranslations } from "next-intl/server";

import { ChampionCard, championsGrid } from "@/app/(site)/(home)/_components/Champions";
import { Feature } from "@/app/(site)/(home)/_components/NowOnPlatform";
import { OpenEmptyRow, OpenLoadError, Section, SectionHead } from "@/components/site/open-layout";
import type { FinishedTournament } from "@/lib/tournament/finished";
import type { Tournament } from "@/types/tournament.types";
import type { Workspace } from "@/types/workspace.types";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { getCommunityChampions, getCommunityTournament } from "./community.data";
import { ScopedMoreLink } from "./WorkspaceScopeLink";

const TITLE_ID = "now-title";
/** Cards in one row of the champions' grid. */
const ROW = 4;

export function NowInCommunitySkeleton() {
  return (
    <div aria-hidden>
      <Skeleton className="mb-4 h-6 w-52" />
      <div className={championsGrid(ROW)}>
        {Array.from({ length: ROW }, (_, index) => (
          <Skeleton key={index} className="h-60 rounded-xl" />
        ))}
      </div>
    </div>
  );
}

/** What the community is playing or taking entries for, as the home page features it, then who won its last events. */
export async function NowInCommunity({ workspace }: Readonly<{ workspace: Workspace }>) {
  const t = await getTranslations("workspace");
  let active: Tournament | null;
  let finished: FinishedTournament[];
  try {
    [active, finished] = await Promise.all([getCommunityTournament(workspace.id), getCommunityChampions(workspace.id)]);
  } catch {
    return <OpenLoadError what={t("now.what")} dashed />;
  }
  // A tournament whose standings name no first place yet has no champion to show.
  const champions = finished.filter((row) => row.winner);
  const feature = active ? <Feature tournament={active} winner={null} workspace={undefined} /> : null;
  if (finished.length > 0 && champions.length === 0) return feature;

  return (
    <>
      {feature}
      <Section labelledBy={TITLE_ID}>
        <SectionHead
          title={t("now.pastTitle")}
          titleId={TITLE_ID}
          aside={
            <ScopedMoreLink workspaceId={workspace.id} href="/tournaments">
              {t("allTournaments")}
            </ScopedMoreLink>
          }
        />
        {champions.length === 0 ? (
          <OpenEmptyRow>{t(active ? "now.noPast" : "now.noTournaments")}</OpenEmptyRow>
        ) : (
          <ul className={championsGrid(champions.length)}>
            {/* Whole rows only: five cards would leave three holes. */}
            {champions.slice(0, champions.length < 2 * ROW ? ROW : 2 * ROW).map((row) => (
              <li key={row.tournament.id} className="min-w-0">
                <ChampionCard row={row} workspace={undefined} />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
