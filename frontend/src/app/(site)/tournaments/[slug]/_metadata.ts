import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { resolveSiteMetadata } from "@/lib/site/metadata";

import type { TournamentSectionId } from "./_components/tournament-section-nav";
import { getTournamentOverviewState } from "./_data";

/** A section's own title over the layout's: every tab of a tournament was called by the tournament's name alone. */
export const sectionMetadata =
  (section: TournamentSectionId) =>
  async ({ params }: Readonly<{ params: Promise<{ slug: string }> }>): Promise<Metadata> => {
    const { slug } = await params;
    const [state, t, { name }] = await Promise.all([
      getTournamentOverviewState(slug),
      getTranslations("common"),
      resolveSiteMetadata()
    ]);
    return state.kind === "success"
      ? { title: `${t(section)} · ${state.overview.name} | ${name}` }
      : {};
  };
