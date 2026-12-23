"use client";

import { useTranslations } from "next-intl";

import { PageHero } from "@/components/site/PageHero";

/** The name alone: the status chips right under it already count the list, whole and by status. */
const TournamentsHero = () => {
  const t = useTranslations();
  return <PageHero title={t("nav.items.tournaments.title")} />;
};

export default TournamentsHero;
