import { getTranslations } from "next-intl/server";

import { CommunityCard, communityEntries } from "@/app/(site)/communities/_components/Catalogue";
import { MoreLink, Section, SectionHead } from "@/components/site/open-layout";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import disciplineService from "@/services/discipline.service";
import statisticsService from "@/services/statistics.service";
import type { DisciplineDescriptor } from "@/types/discipline.types";

const TITLE_ID = "gw-proof-title";
const SHOWN = 4;

/** Four across, then two by two; a phone's strip shows the next card's edge. */
const GRID_CLASS =
  "grid gap-4 sm:grid-cols-2 xl:grid-cols-4 max-sm:scroll-more max-sm:-mx-4 max-sm:flex max-sm:snap-x max-sm:scroll-px-4 max-sm:gap-3 max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none] max-sm:*:w-68 max-sm:*:shrink-0 max-sm:*:snap-start";

/**
 * Who already runs tournaments here: the catalogue's own cards for the four with a tournament on now or most lately,
 * the platform's totals in one line. When the directory read fails the section is absent: an error box would argue
 * against the page it sits on.
 */
export async function CommunityProof() {
  const [t, entries, totals, games] = await Promise.all([
    getTranslations(),
    communityEntries().catch(() => null),
    statisticsService.getOverallStatistics({ skipWorkspace: true }).catch(() => null),
    disciplineService.list("all").catch((): DisciplineDescriptor[] => [])
  ]);
  const shown = entries?.filter(({ active, last }) => active || last).slice(0, SHOWN);
  if (!entries || !shown?.length) return null;

  return (
    <Section labelledBy={TITLE_ID}>
      <SectionHead
        title={t("getWorkspace.proof.title")}
        titleId={TITLE_ID}
        sub={
          totals
            ? t("getWorkspace.proof.totals", {
                communities: entries.length,
                tournaments: totals.tournaments,
                players: totals.players
              })
            : undefined
        }
        aside={<MoreLink href="/communities">{t("nav.allWorkspaces")}</MoreLink>}
      />
      <ul className={GRID_CLASS}>
        {shown.map((entry) => (
          <li key={entry.workspace.id} className="min-w-0">
            <CommunityCard
              entry={entry}
              games={games.filter((game) => entry.workspace.disciplines_enabled.includes(game.code))}
              heading="h3"
            />
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function CommunityProofSkeleton() {
  return (
    <div aria-hidden>
      <Skeleton className="mb-4 h-13 w-80 max-w-full" />
      <div className={GRID_CLASS}>
        {Array.from({ length: SHOWN }, (_, index) => (
          <Skeleton key={index} className="h-[376px] rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
