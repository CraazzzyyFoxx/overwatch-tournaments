import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";

import { resolveSiteMetadata } from "@/lib/site/metadata";
import tournamentService from "@/services/tournament.service";

/** The room names its tournament in the browser's tab; one that does not load is still a draft. */
export async function generateMetadata({
  params
}: Readonly<{ params: Promise<{ id: string }> }>): Promise<Metadata> {
  const { id } = await params;
  const [tournament, t, site] = await Promise.all([
    tournamentService.getPublicOverview(id).catch(() => null),
    getTranslations("common"),
    resolveSiteMetadata()
  ]);
  const room = tournament ? `${t("draft")} · ${tournament.name}` : t("draft");
  return { title: `${room} | ${site.name}` };
}

export default function DraftRoomLayout({ children }: Readonly<{ children: ReactNode }>) {
  return children;
}
