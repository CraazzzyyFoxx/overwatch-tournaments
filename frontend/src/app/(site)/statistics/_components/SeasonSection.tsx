import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";

import { LinkTabs } from "@/components/kit/LinkTabs";
import { NumbersReveal } from "@/components/site/NumbersReveal";
import { MoreLink, OpenLoadError, Section, SectionHead } from "@/components/site/open-layout";
import { PODIUM, Podium } from "@/components/site/Podium";
import { getFormatter } from "@/lib/datetime/server";
import { getPlayerSlug } from "@/lib/player";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { seasonYearHref, type StatisticsSearch } from "./statistics.model";
import { readSeason } from "./statistics.reads";

const TITLE_ID = "stats-season-title";
/** How many of those sharing the last step are named under the podium. */
const TIED_SHOWN = 3;

function Shell({
  year,
  years = null,
  children
}: Readonly<{ year: number | null; years?: ReactNode; children: ReactNode }>) {
  const t = useTranslations("statistics.season");
  return (
    <Section labelledBy={TITLE_ID} className="flex min-w-0 flex-col">
      <SectionHead
        title={year === null ? t("titleNoYear") : t("title", { year })}
        titleId={TITLE_ID}
        sub={t("sub")}
        aside={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {years}
            <MoreLink href="/docs/players/season">{t("howCounted")}</MoreLink>
          </div>
        }
      />
      {children}
    </Section>
  );
}

/** One calendar year's three best by points for places. A season without players is not a section at all. */
export async function SeasonSection({
  discipline,
  year,
  search
}: Readonly<{ discipline: string | null; year: number | null; search: StatisticsSearch }>) {
  const [t, format, data] = await Promise.all([
    getTranslations("statistics.season"),
    getFormatter(),
    readSeason(discipline, year, "", 1).catch(() => null)
  ]);

  if (data === null) {
    return (
      <Shell year={year}>
        <OpenLoadError what={t("what")} dashed />
      </Shell>
    );
  }
  if (data.total === 0) return null;

  const places = data.results.slice(0, PODIUM);
  const last = places[places.length - 1];
  const tied = data.results.slice(PODIUM).filter((row) => row.rank === last.rank);

  return (
    <Shell
      year={data.year}
      years={
        <LinkTabs
          variant="pill"
          ariaLabel={t("years")}
          activeKey={String(data.year)}
          items={data.years.map((option) => ({
            key: String(option),
            label: String(option),
            href: seasonYearHref(option, search)
          }))}
          scroll={false}
        />
      }
    >
      <Card className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <NumbersReveal
          // The reveal holds on to the figures it found: another year's are another podium.
          key={places.map((row) => `${row.id}:${row.points}`).join()}
          className="flex flex-1 flex-col justify-end px-4 pt-4"
        >
          <Podium
            low
            places={places.map((row) => ({
              key: row.id,
              rank: row.rank,
              href: row.display.canonical ? `/users/${getPlayerSlug(row.display.canonical)}` : null,
              title: `${row.display.name}${row.display.tag ?? ""}`,
              name: row.display.name,
              avatar: row.avatar_url,
              note: t("career", { tournaments: row.tournaments, titles: row.titles }),
              count: row.points,
              shown: format.number(row.points),
              unit: t("pointsUnit", { count: row.points })
            }))}
          />
        </NumbersReveal>
        {tied.length > 0 ? (
          <p className="px-4 py-2.5 text-center text-caption text-[color:var(--aqt-fg-dim)]">
            {t("tied", {
              place: last.rank,
              count: tied.length,
              names: tied
                .slice(0, TIED_SHOWN)
                .map((row) => row.display.name)
                .join(", "),
              more: tied.length > TIED_SHOWN ? "yes" : "no"
            })}
          </p>
        ) : null}
      </Card>
    </Shell>
  );
}

export function SeasonSkeleton({ year }: Readonly<{ year: number | null }>) {
  return (
    <Shell year={year}>
      <Skeleton className="min-h-96 w-full flex-1 rounded-xl" />
    </Shell>
  );
}
