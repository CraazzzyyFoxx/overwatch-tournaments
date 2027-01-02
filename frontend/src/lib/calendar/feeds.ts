import { getTranslations } from "next-intl/server";

import { SITE_NAME, SITE_URL_OBJ } from "@/config/site";
import { isNotFoundError } from "@/lib/api/error";
import { readPublic } from "@/lib/api/public";
import { FFA_STAGE_TYPES } from "@/lib/bracket/projection";
import { bracketRoundLabel, UNKNOWN_ROUND_SHAPE } from "@/lib/bracket/round-name";
import { renderCalendar, type CalendarEvent } from "@/lib/calendar/ics";
import { duelSeats, isLobby } from "@/lib/encounter/seats";
import { decodePlayerSlug, splitHandle } from "@/lib/player";
import { nodesOfKind } from "@/lib/tournament/flow-nodes";
import { TOURNAMENT_PHASES } from "@/lib/tournament/lifecycle";
import { isTournamentStatusEnded } from "@/lib/tournament/status";
import { tournamentHref } from "@/lib/tournament/url";
import userService from "@/services/user.service";
import type { Encounter } from "@/types/encounter.types";
import type { FfaLobby } from "@/types/ffa.types";
import type { PaginatedResponse } from "@/types/pagination.types";
import type { RegistrationListResponse } from "@/types/registration.types";
import type { Tournament } from "@/types/tournament.types";
import type { EncounterWithUserStats } from "@/types/user.types";

/** A match has no planned end: half an hour a map, so a Bo3 takes an hour and a half. */
const MAP_MS = 30 * 60_000;
/** A recorded end further than this from the planned start is imported history, not this match's length. */
const MAX_MATCH_MS = 12 * 60 * 60_000;
/** How far back a player's feed reaches: their latest tournaments with a match, open ones aside. */
const PLAYER_TOURNAMENTS = 10;
/** Open tournaments whose participants lists a player's feed looks through, the earliest first. */
const LISTED_TOURNAMENTS = 30;
/** Tournaments a player's feed reads at a time. */
const BATCH = 5;

const OPEN_STATUSES = TOURNAMENT_PHASES.filter((status) => !isTournamentStatusEnded(status));

/** A match with a time. A lobby has a name of its own and no two sides. */
interface TimedMatch {
  id: number;
  title: string;
  /** Stage, round and best-of, as far as they are known. */
  place: string;
  start: Date;
  end: Date;
}

/** `null` for what the public may not see; any other failure fails the feed, as a gap would delete events. */
async function orHidden<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
}

/** `Promise.all` a batch at a time; a failed batch starts no further reads. */
async function inBatches<T, R>(items: readonly T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += BATCH) {
    results.push(...(await Promise.all(items.slice(start, start + BATCH).map(read))));
  }
  return results;
}

const readTournament = (ref: string | number) =>
  readPublic<Tournament>(`/api/v1/tournaments/${encodeURIComponent(ref)}`, { entities: ["stages"] });

async function readTimedMatches(tournament: Tournament): Promise<TimedMatch[]> {
  const t = await getTranslations();
  const [encounters, ...lobbies] = await Promise.all([
    readPublic<PaginatedResponse<Encounter>>("/api/v1/encounters", {
      workspace_id: tournament.workspace_id,
      tournament_id: tournament.id,
      page: 1,
      per_page: -1,
      sort: "scheduled_at",
      order: "asc",
      entities: ["stage", "stage_item", "teams"]
    }),
    // The list above holds duels only.
    ...tournament.stages
      .filter((stage) => FFA_STAGE_TYPES.includes(stage.stage_type))
      .map((stage) => readPublic<FfaLobby[]>(`/api/v1/tournaments/${tournament.id}/stages/${stage.id}/ffa`))
  ]);

  const bestOf = (count: number) => t("encounters.bestOfShort", { count });
  const timed = (
    match: Pick<TimedMatch, "id" | "title" | "place">,
    scheduledAt: Date | string | null,
    maps: number,
    endedAt: Date | string | null = null
  ): TimedMatch[] => {
    if (!scheduledAt) return [];
    const start = new Date(scheduledAt);
    const ended = endedAt ? new Date(endedAt).getTime() : 0;
    const known = ended > start.getTime() && ended - start.getTime() <= MAX_MATCH_MS;
    return [{ ...match, start, end: new Date(known ? ended : start.getTime() + maps * MAP_MS) }];
  };

  return [
    ...encounters.results
      .filter((encounter) => !isLobby(encounter))
      .flatMap((encounter) => {
        const { key, n } = bracketRoundLabel(encounter.round, UNKNOWN_ROUND_SHAPE);
        const round = n === undefined ? t(`bracket.${key}`) : t(`bracket.${key}`, { n: String(n) });
        return timed(
          {
            id: encounter.id,
            title: duelSeats(encounter.teams)
              .map((seat) => seat?.name ?? t("common.tbd"))
              .join(" — "),
            place: [
              encounter.stage_item?.name ?? encounter.stage?.name,
              encounter.round ? round : null,
              bestOf(encounter.best_of)
            ]
              .filter(Boolean)
              .join(" · ")
          },
          encounter.scheduled_at ?? null,
          encounter.best_of,
          encounter.ended_at
        );
      }),
    ...lobbies.flat().flatMap((lobby) =>
      timed(
        {
          id: lobby.encounter_id,
          title: lobby.name,
          place: [
            tournament.stages.find((stage) => stage.id === lobby.stage_id)?.name,
            bestOf(lobby.best_of)
          ]
            .filter(Boolean)
            .join(" · ")
        },
        lobby.scheduled_at,
        lobby.best_of
      )
    )
  ];
}

/** One host in every UID: the same match read on a community's own host is the same event. */
const uid = (kind: "encounter" | "tournament", id: number) => `${kind}-${id}@${SITE_URL_OBJ.hostname}`;

function matchEvent(match: TimedMatch, tournament: Tournament, origin: string): CalendarEvent {
  const url = `${origin}/encounters/${match.id}`;
  return {
    uid: uid("encounter", match.id),
    title: match.title,
    description: [tournament.name, match.place, url].join("\n"),
    url,
    when: { start: match.start, end: match.end }
  };
}

/** Tournament days are UTC midnights (see `formatDateRange`), so the day is read in UTC whatever the zone. */
const utcDay = (value: Date | string) => new Date(value).toISOString().slice(0, 10);

/** `null` for a tournament without dates. */
function tournamentDays({ start_date, end_date }: Tournament): { firstDay: string; lastDay: string } | null {
  // An announced tournament may have no dates yet, whatever the type says.
  if (!start_date) return null;
  const firstDay = utcDay(start_date);
  const lastDay = end_date ? utcDay(end_date) : firstDay;
  return { firstDay, lastDay: lastDay < firstDay ? firstDay : lastDay };
}

function tournamentEvent(tournament: Tournament, origin: string): CalendarEvent[] {
  const when = tournamentDays(tournament);
  if (!when) return [];
  const url = `${origin}${tournamentHref(tournament)}`;
  return [{ uid: uid("tournament", tournament.id), title: tournament.name, description: url, url, when }];
}

/** Every match with a time; while none has one, the tournament's own days. */
export async function tournamentCalendar(slug: string, origin: string): Promise<string> {
  const tournament = await readTournament(slug);
  const matches = await readTimedMatches(tournament);
  const events = matches.length
    ? matches.map((match) => matchEvent(match, tournament, origin))
    : tournamentEvent(tournament, origin);
  return renderCalendar(tournament.name, events, new Date());
}

/** Whether the public participants list names the player as approved. An organizer may hide that list. */
async function isApproved(tournament: Tournament, playerId: number): Promise<boolean> {
  for (const node of nodesOfKind(tournament, "registration")) {
    const list = await orHidden(
      readPublic<RegistrationListResponse>(`/api/v1/tournaments/${tournament.id}/registration/list`, {
        registration_node_id: node.id
      })
    );
    if (list?.registrations.some((entry) => entry.user_id === playerId && entry.status === "approved")) return true;
  }
  return false;
}

/**
 * The player's matches with a time in their latest tournaments, and the days of
 * the coming tournaments they are in that have none. `workspaceId` is a
 * community host's own; `null` spans the platform.
 */
export async function playerCalendar(
  slug: string,
  origin: string,
  workspaceId: number | null
): Promise<string> {
  const player = await userService.getUserByName(decodePlayerSlug(slug));
  const workspace = { workspace_id: workspaceId ?? "all" };
  const [played, open] = await Promise.all([
    // This read has neither times nor a visibility gate: it only says which matches are the player's. All of them:
    // it orders an unplayed match by its creation, so a page could leave out a coming match made long ago.
    readPublic<PaginatedResponse<EncounterWithUserStats>>(`/api/v1/users/${player.id}/encounters`, {
      ...workspace,
      page: 1,
      per_page: -1,
      sort: "played_at",
      order: "desc"
    }),
    readPublic<PaginatedResponse<Tournament>>("/api/v1/tournaments", {
      ...workspace,
      page: 1,
      per_page: -1,
      sort: "start_date",
      order: "asc",
      status: OPEN_STATUSES,
      entities: ["flow_nodes"]
    })
  ]);
  const matchIds = new Set(played.results.map((encounter) => encounter.id));
  const tournamentIds = [...new Set(played.results.map((encounter) => encounter.tournament_id))];

  const openIds = new Set(open.results.map((tournament) => tournament.id));
  const readIds = tournamentIds.filter((id, index) => index < PLAYER_TOURNAMENTS || openIds.has(id));

  const timedTournaments = new Set<number>();
  const matchEvents = await inBatches(readIds, async (id) => {
    const tournament = await orHidden(readTournament(id));
    const matches = tournament && (await orHidden(readTimedMatches(tournament)));
    if (!tournament || !matches) return [];
    const own = matches.filter((match) => matchIds.has(match.id));
    if (own.length) timedTournaments.add(id);
    return own.map((match) => matchEvent(match, tournament, origin));
  });

  const now = new Date();
  const today = utcDay(now);
  const coming = open.results.filter((tournament) => {
    const days = tournamentDays(tournament);
    return days !== null && days.lastDay >= today && !timedTournaments.has(tournament.id);
  });
  const [withMatches, others] = [true, false].map((has) =>
    coming.filter((tournament) => tournamentIds.includes(tournament.id) === has)
  );
  // shortcut: no public read lists a player's registrations, so past LISTED_TOURNAMENTS a far tournament is left out.
  const approved = await inBatches(others.slice(0, LISTED_TOURNAMENTS), async (tournament) =>
    (await isApproved(tournament, player.id)) ? [tournament] : []
  );
  const dayEvents = [...withMatches, ...approved.flat()].flatMap((tournament) => tournamentEvent(tournament, origin));

  return renderCalendar(
    `${splitHandle(player.name).name} · ${SITE_NAME}`,
    [...matchEvents.flat(), ...dayEvents],
    now
  );
}

/** The feed as a response: 404 for what the public cannot see, 503 (the app keeps its last copy) when a read failed. */
export async function calendarResponse(feed: Promise<string>): Promise<Response> {
  try {
    return new Response(await feed, {
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Cache-Control": "public, max-age=300",
        // The round names follow the reader's language.
        Vary: "Accept-Language, Cookie"
      }
    });
  } catch (error) {
    if (isNotFoundError(error)) return new Response("Not found", { status: 404 });
    console.error("calendar feed failed:", error);
    return new Response("Service temporarily unavailable", { status: 503, headers: { "Retry-After": "300" } });
  }
}
