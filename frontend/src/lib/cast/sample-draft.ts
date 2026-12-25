import type { CastData } from "@/hooks/cast/useCastData";
import { draftFact, type CastDraft, type CastDraftPick } from "@/lib/cast/draft";
import type { CastTranslator } from "@/lib/cast/placeholders";

/** Eight teams pick four players each; this is the second round. */
const PICKS = 32;
const PICK = 14;

/** A draft in its middle, made of the sample teams. */
export function sampleDraft(
  match: NonNullable<CastData["match"]>,
  until: number,
  t: CastTranslator
): CastDraft | null {
  const { a, b } = match.teams;
  const drafted = [a, b]
    .flatMap((team) =>
      team.players.filter((player) => !player.captain).map((player, order) => ({ team, player, order }))
    )
    .sort((left, right) => left.order - right.order);
  return {
    status: "picking",
    round: 2,
    pick: PICK,
    picks: PICKS,
    turn: { team: a.name, deadline: new Date(until).toISOString() },
    made: drafted.map(
      ({ team, player }, index): CastDraftPick => ({
        number: PICK - index,
        team: team.name,
        teamColor: team.captainHeroColor,
        player: player.name,
        roleName: t("draft.sampleRole", { role: player.role ?? "other" }) || null,
        roleIconUrl: player.roleIconUrl,
        rank: player.rank,
        heroUrls: player.heroUrls.slice(0, 2),
        fact: draftFact({ tournaments_won: 0, mvp_maps: 4, maps: 37, maps_won: 23 }, t)
      })
    )
  };
}
