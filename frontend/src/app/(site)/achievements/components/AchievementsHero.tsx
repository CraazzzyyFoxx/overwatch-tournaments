"use client";

import { useTranslations } from "next-intl";

import { PageHero } from "@/components/site/PageHero";
import { useFormatter } from "@/lib/datetime/client";

interface AchievementsHeroProps {
  total: number;
  /** Share (percent) of players holding the rarest achievement anyone holds; null when none is earned. */
  rarestPct: number | null;
  /** Earned (player, achievement) pairs: the sum of holders across the catalog. */
  unlocks: number;
}

/** The catalog's name, its size, and one line on how it has been earned. */
const AchievementsHero = ({ total, rarestPct, unlocks }: AchievementsHeroProps) => {
  const t = useTranslations();
  const format = useFormatter();

  return (
    <PageHero
      title={t("achievements.hero.title")}
      count={format.number(total)}
      lede={
        rarestPct === null
          ? undefined
          : t("achievements.hero.summary", {
              unlocks,
              rarest: format.number(rarestPct / 100, { style: "percent", maximumFractionDigits: 2 })
            })
      }
    />
  );
};

export default AchievementsHero;
