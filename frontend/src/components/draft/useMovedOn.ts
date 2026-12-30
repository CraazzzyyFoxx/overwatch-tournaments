import { useTranslations } from "next-intl";

import { lastResolvedPick } from "@/lib/draft/room-model";
import { splitHandle } from "@/lib/player";
import type { DraftBoard, DraftPick } from "@/types/draft.types";

/** The same turn: a round seated by team average may hand a pick to another team after a rollback. */
export function sameTurn(left: DraftPick | null, right: DraftPick | null): boolean {
  return left?.id === right?.id && left?.draft_team_id === right?.draft_team_id;
}

/**
 * An organizer's action is about the pick it was opened on, and captains go on picking under it. Reads what happened
 * instead once the board has left that pick; `null` while the action still holds. `turn` is a pick about to be made
 * (the autopick, a pick for a captain), `rollback` the last one made: the same player on it, for one rolled back and
 * made again keeps its id.
 */
export function useMovedOn(
  board: DraftBoard | null
): (act: "turn" | "rollback", held: DraftPick | null | undefined) => string | null {
  const t = useTranslations("draftRedesign.admin.movedOn");
  return (act, held) => {
    if (board == null || held == null) return null;
    const now = act === "turn" ? board.current_pick : lastResolvedPick(board);
    if (act === "turn" ? sameTurn(now, held) : now?.id === held.id && now.picked_player_id === held.picked_player_id) return null;
    let made: DraftPick | null | undefined;
    if (act === "turn") made = board.picks.find((pick) => pick.id === held.id);
    else if (now && now.overall_no >= held.overall_no) made = now;
    const player = board.players.find((entry) => entry.id === made?.picked_player_id);
    if (!made || !player) return t("other");
    return t("picked", { pick: made.overall_no, team: teamNameOf(board, made), player: player.display.name });
  };
}

/** The team of a pick, by its captain's name without the tag. */
export function teamNameOf(board: DraftBoard, pick: DraftPick | null): string {
  return splitHandle(board.teams.find((team) => team.id === pick?.draft_team_id)?.name ?? "\u2014").name;
}
