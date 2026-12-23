"use client";

import { useTranslations } from "next-intl";

import { PageHero } from "@/components/site/PageHero";
import { useFormatter } from "@/lib/datetime/client";
import type { UserOverviewStats } from "@/types/user.types";

/** The roster's name, its size, and one line on how alive it is. */
export function UsersIndexHero({ stats }: Readonly<{ stats: UserOverviewStats | undefined }>) {
  const t = useTranslations();
  const format = useFormatter();

  return (
    <PageHero
      title={t("users.list.hero.title")}
      count={stats ? format.number(stats.total_players) : undefined}
      lede={
        stats
          ? t("users.list.hero.summary", {
              active: stats.active_last_30d,
              logs: stats.with_logs_count,
              average: format.number(stats.avg_tournaments_per_player, { maximumFractionDigits: 1 })
            })
          : undefined
      }
    />
  );
}
