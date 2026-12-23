"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

import { PageHero } from "@/components/site/PageHero";

/** The comparison page's header (the board starts right under it); its headline figures (`aside`) are the browsed game's module's. */
const HeroCompareHero = ({ aside }: Readonly<{ aside: ReactNode }>) => {
  const t = useTranslations();

  return <PageHero title={t("users.heroesCompare.hero.title")} aside={aside} />;
};

export default HeroCompareHero;
