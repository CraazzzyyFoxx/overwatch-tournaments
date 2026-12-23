import EncounterRosterPanel from "@/components/match/EncounterRosterPanel";
import { seatAt } from "@/lib/encounter/seats";
import type { Encounter } from "@/types/encounter.types";

/**
 * What there is to look at while the captains confirm: who plays. Neither session exists yet, so there is no pool and
 * no step to draw; the stage above says whom the room waits for.
 */
export function PregameReadiness({ encounter }: Readonly<{ encounter: Encounter }>) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {([1, 2] as const).map((slot) => (
        <EncounterRosterPanel
          key={slot}
          team={seatAt(encounter.teams, slot)?.team ?? null}
          slot={slot}
          workspaceId={encounter.workspace_id}
          discipline={encounter.discipline}
          tournamentGrid={encounter.tournament?.division_grid_version ?? null}
        />
      ))}
    </div>
  );
}
