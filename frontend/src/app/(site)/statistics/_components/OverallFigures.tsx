import { getTranslations } from "next-intl/server";

import { StatBand } from "@/components/site/StatBand";
import { OpenEmptyRow, OpenLoadError } from "@/components/site/open-layout";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { getFormatter } from "@/lib/datetime/server";
import { isTenantHost } from "@/lib/site/tenant-host";
import statisticsService from "@/services/statistics.service";
import type { TournamentOverall } from "@/types/statistics.types";

const FIGURES = [
  "tournaments",
  "players",
  "encounters",
  "maps",
  "hours",
  "days"
] as const satisfies readonly (keyof TournamentOverall)[];

/** The platform's all-time totals under the page title: open figures, game-neutral. */
export async function OverallFigures() {
  const skipWorkspace = !(await isTenantHost());
  const [t, format, overall] = await Promise.all([
    getTranslations("statistics.figures"),
    getFormatter(),
    statisticsService.getOverallStatistics({ skipWorkspace }).catch(() => null)
  ]);

  if (overall === null) return <OpenLoadError what={t("what")} />;
  if (overall.tournaments === 0) return <OpenEmptyRow>{t("empty")}</OpenEmptyRow>;

  return (
    <StatBand
      label={t("label")}
      stats={FIGURES.map((key) => ({ key, label: t(key), value: format.number(overall[key]) }))}
    />
  );
}

export function OverallFiguresSkeleton() {
  return <Skeleton className="h-[92px] w-full rounded-xl" />;
}
