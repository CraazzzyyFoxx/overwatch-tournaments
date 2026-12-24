import { readPublic } from "@/lib/api/public";
import type { WorkspaceAxis } from "@/lib/site/discipline-scope";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { DisciplineMetadata } from "@/types/discipline.types";
import type { Encounter } from "@/types/encounter.types";
import type { PaginatedResponse } from "@/types/pagination.types";
import type { RegistrationListResponse } from "@/types/registration.types";
import type { Team } from "@/types/team.types";
import type { Tournament } from "@/types/tournament.types";
import type { User, UserProfile, UserTournamentList } from "@/types/user.types";
import type { Workspace } from "@/types/workspace.types";

// Everything a share card reads. A card is one for all its readers, so none of these reads knows who asked: the page's
// own services would send the opener's session along.

/** A read a card can draw without: logged, and `fallback` instead. */
export async function orElse<T, F>(what: string, read: Promise<T>, fallback: F): Promise<T | F> {
  try {
    return await read;
  } catch (error) {
    console.error(`share card: ${what} unavailable:`, error);
    return fallback;
  }
}

export const readTournament = (ref: string | number) =>
  readPublic<Tournament>(`/api/v1/tournaments/${encodeURIComponent(ref)}`, { entities: ["flow_nodes"] });

export const readNewestTournaments = (count: number) =>
  readPublic<PaginatedResponse<Tournament>>("/api/v1/tournaments", {
    workspace_id: "all",
    per_page: count,
    sort: "start_date",
    order: "desc"
  }).then((page) => page.results);

export const readWorkspace = (id: number) => orElse(`workspace ${id}`, readPublic<Workspace>(`/api/v1/workspaces/${id}`), null);

export const readTeams = (tournament: Tournament) =>
  orElse(
    `teams of tournament ${tournament.id}`,
    readPublic<PaginatedResponse<Team>>("/api/v1/teams", {
      workspace_id: tournament.workspace_id,
      tournament_id: tournament.id,
      per_page: -1,
      entities: ["players", "players.user", "placement"]
    }).then((page) => page.results),
    []
  );

export const readRegistrations = (tournamentId: number, nodeId: number) =>
  orElse(
    `registrations of tournament ${tournamentId}`,
    readPublic<RegistrationListResponse>(`/api/v1/tournaments/${tournamentId}/registration/list`, {
      registration_node_id: nodeId
    }).then((list) => list.registrations),
    []
  );

export const readEncounter = (id: number) =>
  readPublic<Encounter>(`/api/v1/encounters/${id}`, {
    entities: ["teams", "teams.players", "tournament", "tournament.division_grid_version", "stage", "stage_item"]
  });

export const readUser = (slug: string) => readPublic<User>(`/api/v1/users/${encodeURIComponent(slug)}`);

export const readProfile = (id: number, discipline: string | null, axis: WorkspaceAxis) =>
  readPublic<UserProfile>(`/api/v1/users/${id}/profile`, { workspace_id: axis, ...(discipline ? { discipline } : {}) });

/** The tournaments a player finished, with the final place in each: the table every page of the site shows. */
export const readUserTournaments = (id: number, discipline: string, axis: WorkspaceAxis) =>
  orElse(
    `tournaments of player ${id}`,
    readPublic<UserTournamentList>(`/api/v1/users/${id}/tournaments`, { workspace_id: axis, discipline }).then(
      (list) => list.results
    ),
    []
  );

export async function finalPlace(playerId: number, tournament: Tournament): Promise<number | null> {
  const rows = await readUserTournaments(playerId, tournament.discipline, tournament.workspace_id);
  return rows.find((row) => row.id === tournament.id)?.placement ?? null;
}

/** A game's own names and roles on one workspace. */
export const readGame = (axis: WorkspaceAxis, discipline: string) =>
  orElse(
    `game ${discipline}`,
    readPublic<DisciplineMetadata>(`/api/v1/disciplines/${encodeURIComponent(discipline)}/metadata`, { workspace_id: axis }),
    null
  );

/** A game may keep no maps in its catalog, and then the endpoint is a 404. */
export const readMaps = (discipline: string) =>
  readPublic<PaginatedResponse<CatalogEntityRead>>(`/api/v1/catalog/${encodeURIComponent(discipline)}/map`, {
    per_page: 100,
    sort: "slug"
  })
    .then((page) => page.results)
    .catch((): CatalogEntityRead[] => []);
