"use client";

import { ListChecks, Search } from "lucide-react";
import { useTranslations } from "next-intl";

import { EncounterRostersModal } from "@/components/EncounterRostersModal";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { withReturnTo } from "@/lib/auth/return-to";
import type { BracketMatch } from "@/lib/bracket/view";
import { duelSeats } from "@/lib/encounter/seats";
import { cn } from "@/lib/utils";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import { CARD_LINK_TARGET } from "./layout";

const LINK_CLASS = cn(CARD_LINK_TARGET, "text-[color:var(--aqt-fg-muted)]");

/**
 * Where a match card leads: the match, its rosters, its pre-game room. Handed to
 * the card by `BracketView`, so a broadcast, which draws the same cards, does
 * not load the rosters window and its texts.
 */
export function MatchLinks({
  encounter,
  returnTo
}: Readonly<{
  encounter: BracketMatch;
  /** This bracket's own location, so the pre-game room can send viewers back to it. */
  returnTo: string;
}>) {
  const t = useTranslations();
  return (
    <>
      <Button asChild variant="ghost" size="icon-xs" className={LINK_CLASS}>
        <HoverPrefetchLink
          href={`/encounters/${encounter.id}`}
          aria-label={t("bracket.viewMatch")}
          onClick={(e) => e.stopPropagation()}
        >
          <Search aria-hidden />
        </HoverPrefetchLink>
      </Button>
      {/* The roster peek stays on the bracket: a scroll position built up
          over a 32-team tree survives looking at who is playing. The
          pre-game link leaves, because the room is where a captain acts. */}
      <EncounterRostersModal
        encounterId={encounter.id}
        teamNames={[
          duelSeats(encounter.teams)[0]?.name ?? t("common.tbd"),
          duelSeats(encounter.teams)[1]?.name ?? t("common.tbd")
        ]}
      />
      <Button asChild variant="ghost" size="icon-xs" className={LINK_CLASS}>
        <HoverPrefetchLink
          href={withReturnTo(`/tournaments/${encounter.tournament_id}/pregame/${encounter.id}`, returnTo)}
          aria-label={t("bracket.pregameRoom")}
          onClick={(e) => e.stopPropagation()}
        >
          <ListChecks aria-hidden />
        </HoverPrefetchLink>
      </Button>
    </>
  );
}
