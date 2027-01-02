"use client";

import { useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { buildLayout, type BracketLayout } from "@/components/bracket/layout";
import {
  activePlayers,
  encounterQuery,
  heroCardQuery,
  inTime,
  MINUTE,
  ON_AIR,
  settled,
  workspaceQuery
} from "@/hooks/cast/reads";
import { useCastDraft } from "@/hooks/cast/useCastDraft";
import { useCastResult } from "@/hooks/cast/useCastResult";
import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { useCommunityColor } from "@/hooks/cast/useCommunityColor";
import type { OnAirMatches } from "@/hooks/cast/useTournamentCast";
import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import { useRealtimeTopic } from "@/hooks/useRealtimeTopic";
import { BRACKET_STAGE_TYPES, GROUP_STAGE_TYPES } from "@/lib/bracket/projection";
import { UNKNOWN_ROUND_SHAPE } from "@/lib/bracket/round-name";
import { bracketRoundShape } from "@/lib/bracket/view";
import type { CastDraft } from "@/lib/cast/draft";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { decidesTournament, type CastResult } from "@/lib/cast/result";
import { buildSampleCastData } from "@/lib/cast/sample";
import { buildCastSeries, castSeats, shownCastGame, withLatestResult, type CastGame } from "@/lib/cast/series";
import { shownGroups } from "@/lib/cast/table";
import { castStep, lastCastChoice } from "@/lib/cast/turn";
import { catalogListQueryOptions } from "@/lib/catalog/query-options";
import { getDivisionIconSrc } from "@/lib/divisions/grid";
import { seatsBySlot, seatTeam } from "@/lib/encounter/seats";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import { sortTeamPlayers } from "@/lib/player";
import { readAfresh } from "@/lib/realtime/read-afresh";
import { RESOURCE_QUERY_KEYS, resourceQueryKeys, type RealtimeResource } from "@/lib/realtime/resources";
import { findRole, rolePresentation } from "@/lib/roster/ontology";
import { disciplineQueryKeys } from "@/lib/site/discipline-query-keys";
import { groupDisplayName } from "@/lib/tournament/group";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { pickCurrentStage } from "@/lib/tournament/stages";
import disciplineService from "@/services/discipline.service";
import encounterService from "@/services/encounter.service";
import pickBanService from "@/services/pickBan.service";
import teamService from "@/services/team.service";
import tournamentService from "@/services/tournament.service";
import type { CastCaster, CastMark, CastScene, CastSide } from "@/types/cast.types";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { DisciplineMetadata } from "@/types/discipline.types";
import type { Encounter, EncounterTeam } from "@/types/encounter.types";
import type { Team } from "@/types/team.types";
import type { PickBanKind, PickBanState, StageSummary, Standings } from "@/types/tournament.types";
import type { UserDraftCard } from "@/types/user.types";
import type { DivisionGridVersion, Workspace } from "@/types/workspace.types";

// ── what a scene is drawn from ──────────────────────────────────────────────

export interface CastPlayer {
  id: number;
  name: string;
  captain: boolean;
  /** The role's code in the game's own dictionary. */
  role: string | null;
  roleIconUrl: string | null;
  rank: number | null;
  rankIconUrl: string | null;
  /** Portraits of the heroes the player has the most maps on, at most three. */
  heroUrls: string[];
}

export interface CastTeam {
  /** Participation id (`EncounterTeam.id`). */
  id: number;
  /** Tournament team id, the one `CastMark.team_id` names; `null` once the team is deleted. */
  teamId: number | null;
  name: string;
  logoUrl: string | null;
  captainHeroUrl: string | null;
  /** `#rrggbb` of the captain's most played hero. */
  captainHeroColor: string | null;
  players: CastPlayer[];
}

/** A team of the tournament, as the scene of all of them names it. */
export interface CastEntrant {
  id: number;
  name: string;
  players: Pick<CastPlayer, "id" | "name" | "roleIconUrl">[];
}

export interface CastTurn {
  /** Who is choosing; the left team when both are (a blind step). */
  side: CastSide;
  sides: CastSide[];
  kind: PickBanKind;
  /** "{team} is banning a hero". */
  text: string;
  /** ISO, already in this computer's clock; `null` without a timer. */
  deadline: string | null;
}

export interface CastTableRow {
  teamId: number;
  position: number;
  name: string;
  /** "3–0–1": wins, draws, losses. */
  record: string;
  points: number;
  /** The team's logo, else its captain's most played hero. */
  pictureUrl: string | null;
}

export interface CastTableGroup {
  id: number;
  name: string;
  rows: CastTableRow[];
}

export interface CastBracketData {
  air: OnAirMatches;
  /** Tournament team ids of the sides, so their path can be told apart. */
  teams: Record<CastSide, number | null>;
  /** `null` for a stage without a bracket: `groups` are drawn instead. */
  layout: BracketLayout | null;
  groups: CastTableGroup[];
}

export interface CastData {
  workspace: { id: number; name: string; logoUrl: string | null; color: string | null };
  tournament: {
    id: number;
    name: string;
    logoUrl: string | null;
    coverUrl: string | null;
    sponsors: { id: number; name: string; logoUrl: string | null }[];
  } | null;
  /** The stage of the match, else the one being played; "" when there is none. */
  stage: string;
  match: {
    encounterId: number;
    /** Not on air yet: the match after the break. It has no score to show. */
    upNext: boolean;
    round: string;
    bestOf: number;
    teams: Record<CastSide, CastTeam>;
    score: Record<CastSide, number>;
    games: CastGame[];
    turn: CastTurn | null;
    /** Per side: what it is choosing now, or what it chose last for the map in play. */
    actions: Record<CastSide, string | null>;
  } | null;
  /** The match the caster chose as next; without one, the match on air while its series goes on (`now`). */
  next: {
    now: boolean;
    round: string;
    bestOf: number;
    teams: Record<CastSide, { name: string; logoUrl: string | null }>;
  } | null;
  bracket: CastBracketData | null;
  /** How the last map, the series or the whole tournament ended; `null` before the first map is over. */
  result: CastResult | null;
  /** `null` for a tournament without a draft. */
  draft: CastDraft | null;
  /** Who casts now. */
  casters: CastCaster[];
  /** Every team of the tournament by name; empty unless a layer draws them. */
  teams: CastEntrant[];
  /** Milliseconds, already in this computer's clock. */
  pauseUntil: number | null;
}

export interface CastSource {
  workspaceId: number;
  tournamentId: number | null;
  encounterId: number | null;
  /** `encounterId` is the next match, not on air yet. */
  upNext?: boolean;
  nextEncounterId: number | null;
  swapped: boolean;
  marks: CastMark[];
  /** Milliseconds, already in this computer's clock. */
  pauseUntil: number | null;
  /** This computer's clock minus the server's, for the pick/ban deadlines. 0 when absent. */
  clockOffset?: number;
  casters?: CastCaster[];
}

/** What is on air as `useCastData` reads it. */
export function castSourceOf(state: ReceivedCastState): CastSource {
  const clockOffset = state.receivedAt - Date.parse(state.server_time);
  return {
    workspaceId: state.workspace_id,
    tournamentId: state.tournament_id,
    encounterId: state.encounter_id,
    nextEncounterId: state.next_encounter_id,
    swapped: state.swapped,
    marks: state.marks,
    pauseUntil: state.pause_until === null ? null : Date.parse(state.pause_until) + clockOffset,
    clockOffset,
    casters: state.casters
  };
}

/**
 * The reads only some layers draw. `series`: the pick/ban rooms (picked maps,
 * bans, whose turn). `rosters`: every player's heroes and the role dictionary.
 * `bracket`: the stage's matches or table. `next`: the match after this one.
 * `result`: the players of the last map. `draft`: the tournament's draft.
 * `teams`: every team of the tournament.
 */
export type CastNeed = "series" | "rosters" | "bracket" | "next" | "result" | "draft" | "teams";
export const ALL_CAST_NEEDS: readonly CastNeed[] = ["series", "rosters", "bracket", "next", "result", "draft", "teams"];

const SERIES_TEXT = /\{(map|map_number|mode|score_[ab]|turn(_time)?(_[ab])?|last_[ab])\}/;
const NEXT_TEXT = /\{(next|first)_/;
const TEAMS_TEXT = /\{teams_/;
const RESULT_TEXT = /\{(winner|result_[a-z]+)\}/;
const DRAFT_TEXT = /\{draft_/;

/** What a scene has to read to draw its visible layers. */
export function castNeeds(scene: CastScene): readonly CastNeed[] {
  const needs = new Set<CastNeed>();
  for (const layer of scene.layers) {
    if (layer.hidden) continue;
    if (layer.type === "text") {
      if (SERIES_TEXT.test(layer.text)) needs.add("series");
      if (NEXT_TEXT.test(layer.text)) needs.add("next");
      if (RESULT_TEXT.test(layer.text)) needs.add("result");
      if (DRAFT_TEXT.test(layer.text)) needs.add("draft");
      if (TEAMS_TEXT.test(layer.text)) needs.add("teams");
    } else if (layer.type === "bans" || layer.type === "series" || layer.type === "board") needs.add("series");
    else if (layer.type === "picture" && layer.source === "map") needs.add("series");
    else if (layer.type === "roster") needs.add("rosters");
    else if (layer.type === "bracket") needs.add("bracket");
    // After the final it is the champion's roster with its heroes.
    else if (layer.type === "result") needs.add("result").add("rosters");
    else if (layer.type === "mvp") needs.add("result");
    else if (layer.type === "picture" && layer.source === "result_map") needs.add("result");
    else if (layer.type === "teams") needs.add("teams");
    else if (layer.type === "picks") needs.add("draft");
    else if (layer.type === "picture" && layer.source.startsWith("pick_")) needs.add("draft");
  }
  // The maps of the series and their pictures are what a result is told with.
  if (needs.has("result")) needs.add("series");
  return ALL_CAST_NEEDS.filter((need) => needs.has(need));
}

// ── reading it ──────────────────────────────────────────────────────────────

const HEROES_SHOWN = 3;

/** An older page may hear of a resource it does not know. */
const isResource = (name: string): name is RealtimeResource => name in RESOURCE_QUERY_KEYS;

const isOpenRoom = (state: PickBanState | undefined) =>
  state?.session != null && !state.is_complete && state.session.paused_at == null;

function roomQuery(kind: PickBanKind, encounterId: number | null, enabled: boolean) {
  return {
    ...ON_AIR,
    queryKey: encounterQueryKeys.pregameState(encounterId, kind),
    queryFn: inTime(async () => {
      const state = await pickBanService.getPickBanState(kind, encounterId!);
      // The service answers `null` for every failure; kept as data it would wipe the bans off the screen.
      if (state === null) throw new Error(`The ${kind} room of encounter ${encounterId} did not answer`);
      return state;
    }),
    enabled: enabled && encounterId !== null,
    // An open room is settled by whoever reads it: a turn that ran out raises no event of its own.
    refetchInterval: (query: { state: { data?: PickBanState } }) => (isOpenRoom(query.state.data) ? 5_000 : MINUTE / 2)
  };
}

type HeroCards = Record<number, { url: string | null; color: string | null }[]>;

/** Module-level: `useQueries` re-runs an inline `combine` on every render. */
function combineCards(results: UseQueryResult<{ userId: number; card: UserDraftCard }>[]) {
  const heroes: HeroCards = {};
  for (const { data } of results) {
    if (!data) continue;
    heroes[data.userId] = (data.card.characters ?? []).slice(0, HEROES_SHOWN).map(({ character }) => ({
      url: character.image_path,
      color: typeof character.attrs.color === "string" ? character.attrs.color : null
    }));
  }
  return { heroes, settled: results.every(settled) };
}

const byId = (page: { results: CatalogEntityRead[] } | undefined) =>
  new Map((page?.results ?? []).map((entity) => [entity.id, entity]));

/** The game's icon of a player's role; `null` without a role, or before the game's dictionary is read. */
function roleIcon(player: Team["players"][number], metadata: DisciplineMetadata | null): string | null {
  const role = metadata && findRole(metadata, player.role);
  return role ? rolePresentation(metadata.roles, role.id).icon : null;
}

const toEntrants = (teams: readonly Team[], metadata: DisciplineMetadata | null): CastEntrant[] =>
  teams
    .map((team) => ({
      id: team.id,
      name: team.name,
      players: sortTeamPlayers(activePlayers({ team }), metadata).map((player) => ({
        id: player.id,
        name: player.display.name,
        roleIconUrl: roleIcon(player, metadata)
      }))
    }))
    .sort((left, right) => left.name.localeCompare(right.name));

function toTeam(
  seat: EncounterTeam,
  heroes: HeroCards,
  metadata: DisciplineMetadata | null,
  grid: DivisionGridVersion | null
): CastTeam {
  const captainId = seat.team?.captain_id;
  const captainHero = captainId == null ? undefined : heroes[captainId]?.[0];
  return {
    id: seat.id,
    teamId: seat.team_id ?? null,
    name: seat.team?.name ?? seat.name,
    logoUrl: seat.team?.image_url ?? null,
    captainHeroUrl: captainHero?.url ?? null,
    captainHeroColor: captainHero?.color ?? null,
    players: sortTeamPlayers(activePlayers(seat), metadata).map((player) => ({
      id: player.id,
      name: player.display.name,
      captain: player.user_id === captainId,
      role: player.role?.role ?? null,
      roleIconUrl: roleIcon(player, metadata),
      rank: player.rank ?? null,
      rankIconUrl: grid && getDivisionIconSrc(grid, player.division ?? null),
      heroUrls: (heroes[player.user_id] ?? []).flatMap((hero) => hero.url ?? [])
    }))
  };
}

/** A stage's tables in the organizer's order. The pictures are the teams' logos alone. */
function toGroups(
  standings: readonly Standings[],
  stage: Pick<StageSummary, "id" | "name">,
  groupWord: string
): CastTableGroup[] {
  const groups = new Map<number, CastTableGroup & { order: number }>();
  for (const row of standings) {
    if (row.stage_id !== stage.id) continue;
    const item = row.stage_item;
    const id = item?.id ?? stage.id;
    const group = groups.get(id) ?? {
      id,
      name: item ? groupDisplayName(item.name, groupWord) : stage.name,
      order: item?.order ?? 0,
      rows: []
    };
    group.rows.push({
      teamId: row.team_id,
      position: row.position,
      name: row.team?.name ?? "",
      record: `${row.win}–${row.draw}–${row.lose}`,
      points: row.points,
      pictureUrl: row.team?.image_url ?? null
    });
    groups.set(id, group);
  }
  return [...groups.values()]
    .sort((left, right) => left.order - right.order || left.id - right.id)
    .map(({ id, name, rows }) => ({ id, name, rows: rows.sort((left, right) => left.position - right.position) }));
}

const NO_GROUPS: CastTableGroup[] = [];
const NO_CASTERS: CastCaster[] = [];
/** One read per captain: a stage of a hundred teams would ask the server for all of them at once. */
const MAX_PORTRAITS = 40;

/**
 * Everything the scenes draw, live, for one choice of tournament and match.
 *
 * `data` is always the last picture that was complete: a failed or slow read
 * changes nothing on the screen, and another match replaces the old one only
 * when it can be drawn. `null` only before the very first picture. Reads public
 * endpoints alone, so it works in an OBS source nobody signed in to.
 */
export function useCastData(
  source: CastSource,
  needs: readonly CastNeed[] = ALL_CAST_NEEDS
): { data: CastData | null } {
  const { workspaceId, tournamentId, encounterId, upNext = false, swapped, marks, pauseUntil, clockOffset = 0 } = source;
  const { casters = NO_CASTERS } = source;
  const [needSeries, needRosters, needBracket, needNext, needResult, needDraft, needTeams] = ALL_CAST_NEEDS.map(
    (need) => needs.includes(need)
  );
  // Neither read nor waited for by a scene that does not name it: a slow read of it must not hold the score back.
  const chosenNextId = source.nextEncounterId;
  const nextEncounterId = needNext ? chosenNextId : null;
  const t = useTranslations("cast.render");
  const tBracket = useTranslations("bracket");
  const groupWord = useTranslations("common")("group");
  const roundLabel = useBracketRoundLabel({ spoken: true });
  // Over the tree itself the upper rounds are a row of columns and need no "UB", as on the site.
  const columnLabel = useBracketRoundLabel({ bareUpper: true });
  const queryClient = useQueryClient();

  const workspace = useQuery(workspaceQuery(workspaceId)).data;
  const brand = useCommunityColor(
    workspace?.branding_enabled ? workspace.brand_primary : null,
    workspace?.icon_url ?? null
  );
  const tournament = useQuery({
    ...ON_AIR,
    queryKey: tournamentQueryKeys.detail(tournamentId ?? 0),
    queryFn: inTime(() => tournamentService.getPublicOverview(tournamentId!)),
    enabled: tournamentId !== null,
    refetchInterval: 5 * MINUTE
  }).data;

  const encounter = useQuery(encounterQuery(encounterId)).data;
  const next = useQuery(encounterQuery(nextEncounterId));
  const mapRoom = useQuery(roomQuery("map", encounterId, needSeries));
  const heroRoom = useQuery(roomQuery("hero", encounterId, needSeries));

  const discipline = encounter?.discipline ?? "";
  const maps = useQuery({ ...catalogListQueryOptions(discipline, "map"), ...ON_AIR, enabled: needSeries && discipline !== "" });
  const heroes = useQuery({
    ...catalogListQueryOptions(discipline, "character"),
    ...ON_AIR,
    enabled: needSeries && discipline !== ""
  });
  // All the teams are there before the first match is on air.
  const rolesOf = discipline || ((needTeams && tournament?.discipline) || "");
  const metadata = useQuery({
    ...ON_AIR,
    queryKey: disciplineQueryKeys.metadata(workspaceId, rolesOf),
    queryFn: inTime(() => disciplineService.metadata(workspaceId, rolesOf)),
    enabled: (needRosters || needTeams) && rolesOf !== "",
    staleTime: 5 * MINUTE
  });
  const teams = useQuery({
    ...ON_AIR,
    queryKey: tournamentQueryKeys.teams(tournamentId ?? 0, workspaceId),
    queryFn: inTime(() => teamService.getAll({ tournamentId: tournamentId!, workspaceId })),
    enabled: needTeams && tournamentId !== null,
    refetchInterval: 5 * MINUTE
  });

  const cardUserIds = [
    ...new Set(
      (encounter?.teams ?? []).flatMap((seat) => [
        ...(seat.team?.captain_id ? [seat.team.captain_id] : []),
        ...(needRosters ? activePlayers(seat).map((player) => player.user_id) : [])
      ])
    )
  ];
  const cards = useQueries({
    queries: cardUserIds.map((userId) => heroCardQuery(workspaceId, discipline, userId)),
    combine: combineCards
  });

  // The bracket draws every match; a round only needs to know how many there are to be called a final.
  const isElimination = (match: Encounter | undefined) =>
    match?.stage != null && BRACKET_STAGE_TYPES.includes(match.stage.stage_type);
  const encounters = useQuery({
    ...ON_AIR,
    queryKey: needBracket
      ? tournamentQueryKeys.encounters(tournamentId ?? 0, workspaceId)
      : castQueryKeys.rounds(workspaceId, tournamentId),
    queryFn: inTime(() =>
      encounterService.getAll(1, "", tournamentId, -1, undefined, undefined, workspaceId, {
        entities: needBracket ? undefined : []
      })
    ),
    enabled: tournamentId !== null && (needBracket || isElimination(encounter) || isElimination(next.data)),
    refetchInterval: needBracket ? MINUTE / 2 : 10 * MINUTE,
    staleTime: needBracket ? 0 : 5 * MINUTE
  });

  // Lobbies and individual rounds have no picture here: a stage beside them that has one is meant.
  const drawable = tournament?.stages.filter(
    ({ is_published, status, stage_type }) =>
      (is_published || status === "completed") &&
      (BRACKET_STAGE_TYPES.includes(stage_type) || GROUP_STAGE_TYPES.includes(stage_type))
  );
  const stage = !tournament
    ? null
    : (tournament.stages.find((candidate) => candidate.id === encounter?.stage_id) ??
      pickCurrentStage(drawable ?? [], tournament.status) ??
      pickCurrentStage(tournament.stages, tournament.status));
  const hasTable = needBracket && stage !== null && !BRACKET_STAGE_TYPES.includes(stage.stage_type);
  const standings = useQuery({
    ...ON_AIR,
    queryKey: castQueryKeys.standings(tournamentId ?? 0, workspaceId),
    queryFn: inTime(() =>
      tournamentService.getStandings(tournamentId!, {
        workspaceId,
        includeMatchesHistory: false,
        includeTeamGroup: false
      })
    ),
    enabled: hasTable,
    refetchInterval: MINUTE / 2
  });
  const tables = useMemo(
    () => (hasTable && stage ? toGroups(standings.data ?? [], stage, groupWord) : NO_GROUPS),
    [hasTable, stage, standings.data, groupWord]
  );
  // Where a team has no logo, its captain's hero. Never waited for: a picture joins its row when it comes.
  const captains = useMemo(
    () => new Map((standings.data ?? []).flatMap(({ team }) => (team ? [[team.id, team.captain_id] as const] : []))),
    [standings.data]
  );
  const [seatOne, seatTwo] = encounter?.teams ?? [];
  const inView = shownGroups(tables, { a: seatOne?.team_id ?? null, b: seatTwo?.team_id ?? null });
  const portraitIds = [...inView, ...tables.filter((group) => !inView.includes(group))].flatMap((group) =>
    group.rows.flatMap((row) => (row.pictureUrl ? [] : (captains.get(row.teamId) ?? [])))
  );
  const portraits = useQueries({
    queries: tournament
      ? [...new Set(portraitIds)]
          .slice(0, MAX_PORTRAITS)
          .map((userId) => heroCardQuery(workspaceId, tournament.discipline, userId))
      : [],
    combine: combineCards
  }).heroes;

  // ── kept fresh by the topics the site already publishes ──
  // Refetched at once, not through the site's jittered batches: those wait on a timer, a hidden OBS source gets one
  // a minute, and the scene would come on with the old score. A community has a handful of these pages, no herd.
  const refreshMatches = () => {
    for (const id of [encounterId, nextEncounterId]) {
      if (id === null) continue;
      void readAfresh(queryClient, encounterQueryKeys.detail(id));
      for (const kind of ["map", "hero"] as const) void readAfresh(queryClient, encounterQueryKeys.pregameState(id, kind));
    }
  };
  const refreshTournament = (resources: readonly RealtimeResource[]) => {
    for (const queryKey of resourceQueryKeys(resources, tournamentId!, { workspaceId })) {
      void readAfresh(queryClient, queryKey);
    }
    if (resources.includes("tournament.encounters") || resources.includes("tournament.structure")) {
      refreshMatches();
      // The champion waits for the last of these to end.
      if (needResult) void readAfresh(queryClient, castQueryKeys.rounds(workspaceId, tournamentId));
    }
  };
  // After a (re)connect whatever happened before it is unknown, to a read already on its way too.
  useRealtimeTopic<{ resources?: string[] }>(
    tournamentId === null ? null : `tournament:${tournamentId}:invalidation`,
    (event) => refreshTournament((event.data.resources ?? []).filter(isResource)),
    [],
    () => refreshTournament(["tournament.structure"])
  );
  const roomTopic = (name: string) => (needSeries && encounterId !== null ? `encounter:${encounterId}:${name}` : null);
  // The tournament's confirmation above re-reads the match itself; each room answers for its own.
  useRealtimeTopic(
    roomTopic("map-veto"),
    refreshMatches,
    [],
    () => void readAfresh(queryClient, encounterQueryKeys.pregameState(encounterId, "map"))
  );
  useRealtimeTopic(
    roomTopic("pick-ban:hero"),
    refreshMatches,
    [],
    () => void readAfresh(queryClient, encounterQueryKeys.pregameState(encounterId, "hero"))
  );

  // ── the picture ──
  const complete =
    workspace !== undefined &&
    brand.settled &&
    (tournamentId === null || tournament !== undefined) &&
    (!teams.isEnabled || (settled(teams) && settled(metadata))) &&
    (encounterId === null ||
      (encounter !== undefined &&
        cards.settled &&
        (!needSeries || [mapRoom, heroRoom, maps, heroes].every(settled)) &&
        (!needRosters || settled(metadata)))) &&
    (nextEncounterId === null || settled(next)) &&
    (!encounters.isEnabled || settled(encounters)) &&
    (!hasTable || settled(standings));

  const drawn = useMemo((): Omit<CastData, "result" | "draft"> | null => {
    if (!complete || !workspace) return null;

    const stageMatches = (id: number | null | undefined) => (encounters.data?.results ?? []).filter((match) => match.stage_id === id);
    const roundOf = (match: Encounter) => {
      if (match.is_third_place) return tBracket("thirdPlace");
      const type = match.stage?.stage_type;
      const known = type && BRACKET_STAGE_TYPES.includes(type) ? stageMatches(match.stage_id) : [];
      return roundLabel(match.round, known.length > 0 ? bracketRoundShape(type, known) : UNKNOWN_ROUND_SHAPE);
    };

    // One screen never says two results of the match on air: the later of its two reads counts above and in the bracket.
    const listed = needBracket ? encounters.data?.results.find((candidate) => candidate.id === encounterId) : undefined;
    const seats = encounter ? castSeats(encounter.teams, swapped) : { a: null, b: null };
    let match: CastData["match"] = null;
    if (encounter && seats.a && seats.b) {
      const mapState = mapRoom.data ?? null;
      const heroState = heroRoom.data ?? null;
      const rooms = { map: mapState, hero: heroState };
      const items = { map: byId(maps.data), hero: byId(heroes.data) };
      const series = buildCastSeries({ encounter, mapState, heroState, marks, swapped, maps: items.map, heroes: items.hero });
      // The bracket's read has no maps to count: while it is the later one, its standing is the score.
      const ahead =
        listed && listed.result_version > encounter.result_version ? castSeats(listed.teams, swapped) : null;
      const grid =
        encounter.tournament?.division_grid_version ??
        workspace.effective_division_grid_versions[encounter.discipline] ??
        null;
      const teams = {
        a: toTeam(seats.a, cards.heroes, metadata.data ?? null, grid),
        b: toTeam(seats.b, cards.heroes, metadata.data ?? null, grid)
      };
      const seatIds = { a: seats.a.id, b: seats.b.id };
      const step = castStep(rooms, seatIds);
      const action =
        step === null
          ? ""
          : step.action === "side_pick"
            ? "side"
            : `${step.kind}_${step.action === "assign" ? "pick" : step.action}`;
      const position = shownCastGame(series.games)?.position ?? 1;
      const actionOf = (side: CastSide): string | null => {
        if (step?.sides.includes(side)) return t("turn", { action, team: teams[side].name });
        const last = lastCastChoice(rooms, seatIds[side], position);
        const item = last && items[last.kind].get(last.itemId);
        return last && item ? t("last", { action: last.action, team: teams[side].name, item: item.name }) : null;
      };
      match = {
        encounterId: encounter.id,
        upNext,
        round: roundOf(encounter),
        bestOf: encounter.best_of,
        teams,
        ...series,
        score: ahead ? { a: ahead.a?.score ?? 0, b: ahead.b?.score ?? 0 } : series.score,
        turn: step && {
          side: step.sides[0],
          sides: step.sides,
          kind: step.kind,
          text:
            step.sides.length > 1 ? t("turnBoth", { action }) : t("turn", { action, team: teams[step.sides[0]].name }),
          deadline: step.deadlineMs === null ? null : new Date(step.deadlineMs + clockOffset).toISOString()
        },
        actions: { a: actionOf("a"), b: actionOf("b") }
      };
    }

    const [nextA, nextB] = seatsBySlot(next.data?.teams).map((seat) => {
      const team = seatTeam(seat)!;
      return { name: team.name, logoUrl: team.image_url ?? null };
    });
    let upcoming: CastData["next"] = null;
    if (next.data && nextA && nextB) {
      upcoming = { now: false, round: roundOf(next.data), bestOf: next.data.best_of, teams: { a: nextA, b: nextB } };
    } else if (needNext && nextEncounterId === null && match?.games.some((game) => game.state === "current")) {
      // The next match goes on air while the break is still on the screen; a break inside a series returns to it.
      const { a, b } = match.teams;
      upcoming = {
        now: true,
        round: match.round,
        bestOf: match.bestOf,
        teams: { a: { name: a.name, logoUrl: a.logoUrl }, b: { name: b.name, logoUrl: b.logoUrl } }
      };
    }

    const pictured = tables.map((group) => ({
      ...group,
      rows: group.rows.map((row) => ({
        ...row,
        pictureUrl: row.pictureUrl ?? portraits[captains.get(row.teamId) ?? 0]?.[0]?.url ?? null
      }))
    }));
    return {
      workspace: {
        id: workspace.id,
        name: workspace.name,
        logoUrl: workspace.icon_url,
        color: brand.color
      },
      tournament: tournament
        ? {
            id: tournament.id,
            name: tournament.name,
            logoUrl: tournament.logo_url ?? null,
            coverUrl: tournament.cover_image_url ?? null,
            sponsors: [...(tournament.sponsors ?? [])]
              .sort((left, right) => left.sort_order - right.sort_order)
              .map(({ id, name, logo_url }) => ({ id, name, logoUrl: logo_url ?? null }))
          }
        : null,
      stage: encounter?.stage?.name ?? stage?.name ?? "",
      match,
      next: upcoming,
      bracket:
        needBracket && stage
          ? {
              air: upNext
                ? { encounterId: null, nextEncounterId: encounterId }
                : { encounterId, nextEncounterId: chosenNextId },
              teams: { a: seats.a?.team_id ?? null, b: seats.b?.team_id ?? null },
              layout: hasTable
                ? null
                : buildLayout(
                    stageMatches(stage.id).map((row) => (row === listed ? withLatestResult(row, encounter) : row)),
                    stage.stage_type,
                    columnLabel
                  ),
              groups: pictured
            }
          : null,
      casters,
      teams: toEntrants(teams.data?.results ?? [], metadata.data ?? null),
      pauseUntil
    };
  }, [
    complete,
    workspace,
    brand.color,
    casters,
    teams.data,
    tournament,
    encounter,
    encounterId,
    upNext,
    chosenNextId,
    needNext,
    nextEncounterId,
    next.data,
    mapRoom.data,
    heroRoom.data,
    maps.data,
    heroes.data,
    metadata.data,
    cards,
    encounters.data,
    tables,
    captains,
    portraits,
    stage,
    hasTable,
    needBracket,
    swapped,
    marks,
    pauseUntil,
    clockOffset,
    roundLabel,
    columnLabel,
    t,
    tBracket
  ]);

  const { result, settled: resultSettled } = useCastResult({
    enabled: needResult,
    encounter,
    match: drawn?.match ?? null
  });
  const { draft, settled: draftSettled } = useCastDraft({
    enabled: needDraft,
    workspaceId,
    tournamentId,
    clockOffset
  });
  const fresh = useMemo((): CastData | null => {
    if (!drawn || !resultSettled || !draftSettled) return null;
    const winner = result?.kind === "series" && result.winner ? drawn.match?.teams[result.winner] : undefined;
    const champion =
      encounter !== undefined &&
      winner !== undefined &&
      decidesTournament(encounter, winner.id, tournament?.stages ?? [], encounters.data?.results ?? []);
    return { ...drawn, result: result && champion ? { ...result, kind: "champion" } : result, draft };
  }, [drawn, result, resultSettled, draft, draftSettled, encounter, tournament, encounters.data]);

  const [last, setLast] = useState(fresh);
  if (fresh !== null && fresh !== last) setLast(fresh);
  return { data: fresh ?? last };
}

/**
 * A finished-looking match for a community that has not played one: real maps
 * and heroes of its game, made-up teams. `null` until the catalog is read.
 */
export function useSampleCastData(workspace: Workspace | null = null): { data: CastData | null } {
  const t = useTranslations("cast.render");
  const roundLabel = useBracketRoundLabel({ bareUpper: true });
  const discipline = workspace?.disciplines_enabled[0] ?? "";
  const read = { ...ON_AIR, enabled: discipline !== "" };
  const maps = useQuery({ ...catalogListQueryOptions(discipline, "map"), ...read }).data;
  const heroes = useQuery({ ...catalogListQueryOptions(discipline, "character"), ...read }).data;
  const metadata = useQuery({
    ...read,
    queryKey: disciplineQueryKeys.metadata(workspace?.id ?? "all", discipline),
    queryFn: inTime(() => disciplineService.metadata(workspace?.id ?? "all", discipline)),
    staleTime: 5 * MINUTE
  }).data;
  const [until] = useState(() => Date.now() + 5 * MINUTE);
  const { color } = useCommunityColor(
    workspace?.branding_enabled ? workspace.brand_primary : null,
    workspace?.icon_url ?? null
  );
  const data = useMemo(
    () =>
      maps && heroes
        ? buildSampleCastData({
            workspace,
            color,
            maps: maps.results,
            heroes: heroes.results,
            metadata: metadata ?? null,
            grid: workspace?.effective_division_grid_versions[discipline] ?? null,
            until,
            t,
            roundLabel
          })
        : null,
    [workspace, color, maps, heroes, metadata, discipline, until, t, roundLabel]
  );
  return { data };
}
