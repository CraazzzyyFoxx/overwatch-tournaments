import { useTranslations } from "next-intl";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";

import { SectionHead } from "@/components/match/EncounterAtoms";
import { buildSeriesSlots, looseSlots } from "@/lib/encounter/detail";
import type { Encounter } from "@/types/encounter.types";
import EncounterMapRow from "./EncounterMapRow";

/**
 * The parsed logs of a lobby, in the row every other map gets: numbered ones first, then the logs no game is bound to.
 * Results stay in the lobby table; a game without a log has nothing to add to it here.
 */
export default function LobbyMaps({ encounter }: Readonly<{ encounter: Encounter }>) {
  const t = useTranslations();
  const slots = [...buildSeriesSlots(encounter), ...looseSlots(encounter)].filter((slot) => slot.match != null);
  if (slots.length === 0) return null;

  const series = slots.flatMap((slot) =>
    slot.match == null
      ? []
      : [{ index: slot.index, matchId: slot.match.id, summary: slot.match, game: slot.game, score: null }]
  );
  const clockUnits = {
    h: t("common.duration.h"),
    m: t("common.duration.m"),
    s: t("common.duration.s")
  };

  return (
    <section aria-label={t("common.maps")}>
      <SectionHead title={t("common.maps")} />
      <Card className="flex flex-col divide-y divide-[color:var(--aqt-overlay-border)] overflow-hidden">
        {slots.map((slot) => (
          <EncounterMapRow
            key={slot.index ?? `log-${slot.match?.id}`}
            slot={slot}
            teams={encounter.teams}
            series={series}
            clockUnits={clockUnits}
          />
        ))}
      </Card>
    </section>
  );
}
