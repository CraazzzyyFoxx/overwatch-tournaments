import type { MatchWithStats } from "@/types/encounter.types";

import type { CastMapPlayers, CastStat } from "../types";
import { hasStat, orderPlayers } from "./match/scoreboard.model";
import { playerStat, resolveMatchMvpPlacement } from "./match/stats";
import { owMatchView } from "./match/view";
import { LogStatsName } from "./stat-names";

/** Segment 0 is the whole map. */
const MAP = 0;
/** A sixth row still fits the scene; whoever comes after it only stepped in. */
const TEAM_SHOWN = 6;
const STATS = [
  ["eliminations", LogStatsName.Eliminations],
  ["deaths", LogStatsName.Deaths],
  ["damage", LogStatsName.HeroDamageDealt],
  ["healing", LogStatsName.HealingDealt]
] as const satisfies readonly (readonly [CastStat, LogStatsName])[];

const isBest = (player: Parameters<typeof resolveMatchMvpPlacement>[0]) => resolveMatchMvpPlacement(player, MAP) === 1;

/** The scoreboard of the match page, cut down to what a viewer takes in at a glance. */
export default function castMapPlayers(match: MatchWithStats): CastMapPlayers | null {
  const view = owMatchView(match);
  if (!view) return null;
  return {
    columns: STATS.map(([stat]) => stat),
    players: [view.home, view.away].flatMap((team) => {
      const ordered = orderPlayers(team, MAP, null);
      const shown = ordered.slice(0, TEAM_SHOWN);
      // The scene tells of the best player from this very list.
      const cut = ordered.slice(TEAM_SHOWN).find(isBest);
      if (cut) shown[TEAM_SHOWN - 1] = cut;
      return shown.map((player) => ({
        id: player.workspace_member_id,
        encounterTeamId: team.id,
        name: player.display.name,
        heroUrl: player.heroTimes[MAP]?.[0]?.entity.image_path ?? null,
        best: isBest(player),
        values: Object.fromEntries(
          STATS.flatMap(([stat, name]) => (hasStat(player, MAP, name) ? [[stat, playerStat(player, MAP, name)]] : []))
        )
      }));
    })
  };
}
