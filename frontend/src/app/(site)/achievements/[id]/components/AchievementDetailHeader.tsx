"use client";

import { Fragment } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useFormatter } from "@/lib/datetime/client";

import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { OBJECT_TITLE_CLASS } from "@/components/site/PageHero";
import { AchievementArt } from "@/components/achievements/AchievementArt";
import type { Achievement } from "@/types/achievement.types";
import { classifyRarity, localizedText } from "@/lib/achievements/rarity";

/** Detail-page identity banner: rarity-framed crest, name, description, tags
 *  and who holds it. The rarity tint is inherited from `--rar` on the page root. */
const AchievementDetailHeader = ({ achievement }: { achievement: Achievement }) => {
  const t = useTranslations();
  const locale = useLocale();
  const format = useFormatter();
  const holders = achievement.count ?? 0;
  const description = localizedText(locale, achievement.description_ru, achievement.description_en);

  const rarity = classifyRarity(achievement.rarity * 100);
  // The category and the scope often name the same thing ("Match", "Match").
  const kinds = [
    achievement.category ? t(`achievements.category.${achievement.category}`) : null,
    achievement.scope ? t(`achievements.scope.${achievement.scope}`) : null
  ].filter((kind, index, all) => kind && all.indexOf(kind) === index);

  return (
    <>
      <ObjectBackdrop src={achievement.image_url} kind="glow" />
      <header className="flex min-w-0 items-center gap-4 md:gap-6 md:pt-5">
        <AchievementArt
          achievement={achievement}
          sizes="132px"
          className="aspect-square w-[clamp(80px,10vw,120px)] shrink-0 rounded-2xl border border-[hsl(var(--rar)/0.5)] ring-1 ring-[hsl(var(--rar)/0.14)]"
        />
        <div className="min-w-0">
          <h1 className={OBJECT_TITLE_CLASS}>{achievement.name}</h1>
          {description ? <p className="mt-2 max-w-[42rem] text-ui text-[color:var(--aqt-fg-muted)]">{description}</p> : null}
          <p className="aqt-tnum mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-body text-[color:var(--aqt-fg-muted)]">
            {holders > 0 ? (
              <>
                <b className="font-semibold text-[hsl(var(--rar))]">{t(`achievements.rarityName.${rarity}`)}</b>
                <span aria-hidden>·</span>
                <span>
                  {t("achievements.detail.heldBy", {
                    count: holders,
                    pct: format.number(achievement.rarity, { style: "percent", maximumFractionDigits: 2 })
                  })}
                </span>
              </>
            ) : (
              <span>{t("achievements.detail.heldByNone")}</span>
            )}
            {kinds.map((kind) => (
              <Fragment key={kind}>
                <span aria-hidden>·</span>
                <span>{kind}</span>
              </Fragment>
            ))}
          </p>
        </div>
      </header>
    </>
  );
};

export default AchievementDetailHeader;
