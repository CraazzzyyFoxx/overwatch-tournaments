import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";

import { MoreLink, OpenLoadError, Section, SectionHead } from "@/components/site/open-layout";
import { LinkTabs } from "@/components/kit/LinkTabs";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";
import { isTenantHost } from "@/lib/site/tenant-host";
import statisticsService from "@/services/statistics.service";

import { PlayersNotFound, PlayersPagination, PlayersSearch } from "./PlayersControls";
import { FRAME_CLASS, TableRowsSkeleton } from "./PlayersSection";
import { SeasonRow } from "./SeasonRow";
import { SEASON_PER_PAGE, seasonYearHref, type SeasonParams, type StatisticsSearch } from "./statistics.model";

const TITLE_ID = "stats-season-title";
const URL_PREFIX = "season_";

function Shell({
  year,
  aside = null,
  children
}: Readonly<{ year: number | null; aside?: ReactNode; children: ReactNode }>) {
  const t = useTranslations("statistics.season");
  return (
    <Section labelledBy={TITLE_ID}>
      <SectionHead
        title={year === null ? t("titleNoYear") : t("title", { year })}
        titleId={TITLE_ID}
        sub={
          <>
            {t("sub")} <MoreLink href="/docs/players/season">{t("howCounted")}</MoreLink>
          </>
        }
        aside={aside}
      />
      {children}
    </Section>
  );
}

/** One calendar year's ranking by points for places. A season without players is not a section at all. */
export async function SeasonSection({
  discipline,
  params,
  search
}: Readonly<{ discipline: string | null; params: SeasonParams; search: StatisticsSearch }>) {
  const skipWorkspace = !(await isTenantHost());
  const read = (page: number) =>
    statisticsService.getSeason(discipline, { ...params, page, perPage: SEASON_PER_PAGE }, { skipWorkspace });
  const [t, tPlayers, data] = await Promise.all([
    getTranslations("statistics.season"),
    getTranslations("statistics.players"),
    read(params.page)
      // A game change keeps `season_page`, which the new game's shorter ranking may not have: its last page instead.
      .then((found) =>
        found.results.length === 0 && found.total > 0 ? read(Math.ceil(found.total / SEASON_PER_PAGE)) : found
      )
      .catch(() => null)
  ]);

  if (data === null) {
    return (
      <Shell year={params.year}>
        <OpenLoadError what={t("what")} dashed />
      </Shell>
    );
  }
  if (data.total === 0 && params.query === "") return null;

  const aside = (
    <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
      <LinkTabs
        variant="pill"
        ariaLabel={t("years")}
        activeKey={String(data.year)}
        items={data.years.map((year) => ({
          key: String(year),
          label: String(year),
          href: seasonYearHref(year, search)
        }))}
        scroll={false}
      />
      <PlayersSearch label={t("search")} placeholder={tPlayers("searchPlaceholder")} prefix={URL_PREFIX} />
    </div>
  );
  if (data.results.length === 0) {
    return (
      <Shell year={data.year} aside={aside}>
        <PlayersNotFound
          title={tPlayers("notFoundTitle")}
          description={tPlayers("notFound", { query: params.query })}
          actionLabel={tPlayers("resetSearch")}
          prefix={URL_PREFIX}
        />
      </Shell>
    );
  }

  return (
    <Shell year={data.year} aside={aside}>
      <div role="group" aria-labelledby={TITLE_ID} tabIndex={0} className={FRAME_CLASS}>
        <Table wrapperClassName="overflow-visible">
          <TableHeader>
            <TableRow className="whitespace-nowrap border-[color:var(--aqt-overlay-border)]">
              <TableHead scope="col" className="w-14 pl-3.5 pr-2 font-medium">
                {tPlayers("col.rank")}
              </TableHead>
              <TableHead scope="col" className="pl-0 pr-3 font-medium">
                {tPlayers("col.player")}
              </TableHead>
              <TableHead scope="col" className="pl-4 pr-3 text-right font-medium lg:pl-8">
                {t("col.points")}
              </TableHead>
              <TableHead scope="col" className="hidden pl-4 pr-3 text-right font-medium sm:table-cell lg:pl-8">
                {tPlayers("col.tournaments")}
              </TableHead>
              <TableHead scope="col" className="hidden pl-4 pr-3 text-right font-medium sm:table-cell lg:pl-8">
                {tPlayers("col.titles")}
              </TableHead>
              <TableHead scope="col" className="hidden pl-4 pr-3 text-right font-medium sm:table-cell lg:pl-8">
                {t("col.podiums")}
              </TableHead>
              <TableHead scope="col" className="w-12 pl-1 pr-3.5">
                <span className="sr-only">{t("col.counted")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.results.map((row) => (
              <SeasonRow key={row.id} row={row} />
            ))}
          </TableBody>
        </Table>
      </div>
      <PlayersPagination
        page={data.page}
        totalPages={Math.max(1, Math.ceil(data.total / SEASON_PER_PAGE))}
        summary={tPlayers("total", { count: data.total })}
        prefix={URL_PREFIX}
      />
    </Shell>
  );
}

export function SeasonSkeleton({ year }: Readonly<{ year: number | null }>) {
  return (
    <Shell year={year} aside={<Skeleton className="h-8 w-full sm:w-64" />}>
      <TableRowsSkeleton rows={SEASON_PER_PAGE} />
      <Skeleton className="mt-3 h-8 w-24" />
    </Shell>
  );
}
