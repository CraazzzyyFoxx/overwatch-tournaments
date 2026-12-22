"use client";

import { useTranslations } from "next-intl";

import { PageHero } from "@/components/site/PageHero";
import { useFormatter } from "@/lib/datetime/client";
import type { EncounterOverview } from "@/types/encounter.types";

import { formatPercent } from "./encounters.helpers";

/** The page's name and what the status tabs under it cannot say: the last week's pace and how much of it has logs. */
export function EncountersHero({ overview }: Readonly<{ overview: EncounterOverview | undefined }>) {
  const t = useTranslations();
  const format = useFormatter();
  const completed = overview?.counts.completed ?? 0;

  return (
    <PageHero
      title={t("encounters.hero.title")}
      lede={
        overview && completed > 0
          ? t("encounters.hero.summary", {
              recent: overview.recent_completed,
              share: formatPercent(format, overview.completed_with_logs / completed)
            })
          : undefined
      }
    />
  );
}
