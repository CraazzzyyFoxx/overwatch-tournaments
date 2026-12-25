import { castClock } from "@/lib/cast/clock";
import type { CastTranslator } from "@/lib/cast/placeholders";
import { splitHandle } from "@/lib/player";
import { findRole, rolePresentation, showsRoles } from "@/lib/roster/ontology";
import { roleOf } from "@/lib/roster/role-ref";
import type { DisciplineMetadata, OntologyRole } from "@/types/discipline.types";
import type { DraftBoard, DraftPick, DraftStatus, DraftTeam } from "@/types/draft.types";
import type { UserDraftCard } from "@/types/user.types";

export interface CastDraftPick {
  /** Number of the pick in the whole draft, from 1. */
  number: number;
  team: string;
  /** `#rrggbb` of the most played hero of that team's captain. */
  teamColor: string | null;
  player: string;
  roleName: string | null;
  roleIconUrl: string | null;
  rank: number | null;
  /** The player's most played heroes, at most two. */
  heroUrls: string[];
  /** One line about the player: titles, MVP maps, wins. */
  fact: string | null;
}

/** The draft of the tournament the broadcast shows. */
export interface CastDraft {
  status: "waiting" | "picking" | "paused" | "done";
  /**
   * The pick the scene is about, from 1: the last one made, before the first
   * the one on the clock. Then how many there are.
   */
  round: number;
  pick: number;
  picks: number;
  /**
   * Who picks now; before the start, who will pick first. The deadline is ISO,
   * already in this computer's clock, and `null` while no clock runs.
   */
  turn: { team: string; deadline: string | null } | null;
  /** Latest first; the scene is about the first of them. */
  made: CastDraftPick[];
}

// ── from the draft room's board ─────────────────────────────────────────────

const STATUS: Record<DraftStatus, CastDraft["status"] | null> = {
  setup: "waiting",
  ready: "waiting",
  live: "picking",
  paused: "paused",
  completed: "done",
  // Called off: there is no draft to show.
  cancelled: null
};

/** The longest list a layer can ask for, and the pick beside it. */
const MADE_SHOWN = 13;
const HEROES_SHOWN = 2;

/** The draft that is running, else the last one. */
export function currentDraftBoard(boards: readonly DraftBoard[]): DraftBoard | null {
  const known = boards
    .filter(({ session }) => STATUS[session.status] !== null)
    .sort((left, right) => right.session.id - left.session.id);
  return known.find(({ session }) => session.status === "live" || session.status === "paused") ?? known.at(0) ?? null;
}

const madePicks = (board: DraftBoard) =>
  board.picks.filter((pick) => pick.picked_player_id !== null).sort((left, right) => right.overall_no - left.overall_no);

/** Not `current_pick`: between "picked" and "the next one is on the clock" it still is the pick just made. */
const openPick = (board: DraftBoard): DraftPick | undefined =>
  board.picks
    .filter((pick) => pick.status === "on_clock" || pick.status === "upcoming")
    .sort((left, right) => left.overall_no - right.overall_no)
    .at(0);

const teamOf = (board: DraftBoard, pick: DraftPick | undefined) =>
  board.teams.find((team) => team.id === pick?.draft_team_id);
const playerOf = (board: DraftBoard, pick: DraftPick | undefined) =>
  board.players.find((player) => player.id === pick?.picked_player_id);

/** A team is usually named after its captain's BattleTag; its number is not for the air, the one in "Team #2" is. */
function teamName(team: DraftTeam | undefined): string {
  if (!team) return "";
  const { name, suffix } = splitHandle(team.name);
  return suffix && /^#\d{4,}$/.test(suffix) ? name : team.name;
}

/**
 * Whose cards the scene needs: the player just picked and his captain. The
 * captain on the clock too, so his team's colour is there when he picks.
 */
export function draftCardUserIds(board: DraftBoard): number[] {
  const last = madePicks(board).at(0);
  const ids = [
    playerOf(board, last)?.user_id,
    teamOf(board, last)?.captain_user_id,
    teamOf(board, openPick(board))?.captain_user_id
  ];
  return [...new Set(ids.flatMap((id) => id ?? []))];
}

/** The two best things to say about a player in one line; `null` when there is nothing. */
export function draftFact(
  card: Pick<UserDraftCard, "tournaments_won" | "mvp_maps" | "maps" | "maps_won">,
  t: CastTranslator
): string | null {
  const facts = [
    card.tournaments_won > 0 ? t("draft.titles", { count: card.tournaments_won }) : null,
    card.mvp_maps ? t("draft.mvp", { count: card.mvp_maps }) : null,
    card.maps_won > 0 ? t("draft.wins", { won: card.maps_won, maps: card.maps }) : null
  ].filter((fact) => fact !== null);
  return facts.length > 0 ? facts.slice(0, 2).join(", ") : null;
}

export function toCastDraft({
  board,
  cards,
  metadata,
  nameOfRole,
  clockOffset,
  t
}: {
  board: DraftBoard;
  /** By user id, as far as they are read. */
  cards: Readonly<Record<number, UserDraftCard>>;
  metadata: DisciplineMetadata | null;
  nameOfRole: (role: OntologyRole) => string;
  /** This computer's clock minus the server's. */
  clockOffset: number;
  t: CastTranslator;
}): CastDraft | null {
  const status = STATUS[board.session.status];
  if (status === null) return null;

  const cardOf = (userId: number | null | undefined) => (userId == null ? undefined : cards[userId]);
  const picked = madePicks(board);
  const made = picked
    .slice(0, MADE_SHOWN)
    .map((pick): CastDraftPick => {
      const team = teamOf(board, pick);
      const player = playerOf(board, pick);
      const card = cardOf(player?.user_id);
      const color = cardOf(team?.captain_user_id)?.characters?.at(0)?.character.attrs.color;
      const target = pick.target_role;
      const role =
        metadata && target && showsRoles(metadata)
          ? findRole(metadata, { dimension: target.dimension, role: roleOf(target) })
          : null;
      return {
        number: pick.overall_no,
        team: teamName(team),
        teamColor: typeof color === "string" ? color : null,
        player: player?.display.name ?? "",
        roleName: role && nameOfRole(role),
        roleIconUrl: role && metadata ? rolePresentation(metadata.roles, role.id).icon : null,
        // Without a role of his own he counts by his one rank; with one, another role's rank would be wrong.
        rank: pick.target_rank_value ?? (target ? null : (player?.effective_rank ?? null)),
        heroUrls: (card?.characters ?? []).slice(0, HEROES_SHOWN).flatMap(({ character }) => character.image_path ?? []),
        fact: card ? draftFact(card, t) : null
      };
    });

  const open = status === "done" ? undefined : openPick(board);
  const picker = teamOf(board, open);
  const expires = status === "picking" ? open?.clock_expires_at : null;
  const about = picked.at(0) ?? open;
  return {
    status,
    round: about?.round_no ?? 1,
    pick: about?.overall_no ?? 1,
    picks: board.picks.length,
    turn: picker
      ? { team: teamName(picker), deadline: expires ? new Date(Date.parse(expires) + clockOffset).toISOString() : null }
      : null,
    made
  };
}

// ── what a scene says about it ──────────────────────────────────────────────

/** The list beside the newest pick: that one is the big one already, unless the draft is over. */
export const listedPicks = (draft: CastDraft, rows: number): CastDraftPick[] =>
  draft.status === "done" ? draft.made.slice(0, rows) : draft.made.slice(1, rows + 1);

export const DRAFT_PLACEHOLDERS = [
  "draft_title",
  "draft_by",
  "draft_player",
  "draft_role",
  "draft_fact",
  "draft_turn",
  "draft_time",
  // Only before the first pick, where the player will stand.
  "draft_first",
  // The heading of the list, gone while the list is empty.
  "draft_list"
] as const;

const NOTHING: Record<(typeof DRAFT_PLACEHOLDERS)[number], string> = {
  draft_title: "",
  draft_by: "",
  draft_player: "",
  draft_role: "",
  draft_fact: "",
  draft_turn: "",
  draft_time: "",
  draft_first: "",
  draft_list: ""
};

function roleWords({ roleName, rank }: CastDraftPick, t: CastTranslator): string {
  if (rank === null) return roleName ?? "";
  return roleName ? t("draft.roleRank", { role: roleName, rank }) : t("draft.rank", { rank });
}

function turnWords({ status, turn }: CastDraft, t: CastTranslator): string {
  if (status !== "picking") return t(`draft.${status}`);
  return turn ? t("draft.picking", { team: turn.team }) : "";
}

export function draftWords(
  draft: CastDraft | null,
  t: CastTranslator,
  now: number
): Record<(typeof DRAFT_PLACEHOLDERS)[number], string> {
  if (!draft) return NOTHING;
  const { round, pick, picks, turn } = draft;
  const last = draft.made.at(0);
  return {
    draft_title: picks > 0 ? t("draft.title", { round, pick, picks }) : "",
    draft_by: last ? t("draft.by", { team: last.team }) : "",
    draft_player: last?.player ?? "",
    draft_role: last ? roleWords(last, t) : "",
    draft_fact: last?.fact ?? "",
    draft_turn: turnWords(draft, t),
    draft_time: turn?.deadline ? castClock(Date.parse(turn.deadline) - now) : "",
    draft_first: !last && turn ? t("draft.first", { team: turn.team }) : "",
    draft_list: listedPicks(draft, 1).length > 0 ? t("draft.list") : ""
  };
}
