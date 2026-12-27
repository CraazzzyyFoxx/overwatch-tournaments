import type { useTranslations } from "next-intl";

import { getTournamentStatusMeta } from "@/lib/tournament/status";

import type { WindowEvent } from "./CommunityWindow";

/** A map's still: what a tournament without a cover of its own is shown under. */
export const FIRST_TOURNAMENT_PICTURE = "/showcase/first-tournament.avif";

/** What a new community's page will open with once its owner starts a tournament. */
export const firstTournament = (t: ReturnType<typeof useTranslations<never>>): WindowEvent => ({
  picture: FIRST_TOURNAMENT_PICTURE,
  status: getTournamentStatusMeta("registration").variant,
  statusLabel: t("common.statusBadge.registration"),
  title: t("getWorkspace.create.firstTournament.title"),
  line: t("getWorkspace.create.firstTournament.line")
});
