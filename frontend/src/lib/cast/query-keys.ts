import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import type { KeyPart } from "@/lib/query-keys";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";

/** Keys for a community's broadcast; `all` is what every one of them but `standings` and `result` sits under. */
export const castQueryKeys = {
  all: (workspaceId: KeyPart) => ["cast", workspaceId] as const,
  state: (workspaceId: KeyPart) => ["cast", workspaceId, "state"] as const,
  /** A press of the panel on its way: the key of a mutation. */
  update: (workspaceId: KeyPart) => ["cast", workspaceId, "update"] as const,
  /** Keyed by the style the state names, so a saved or re-chosen style is a new read. */
  currentStyle: (workspaceId: KeyPart, styleId: KeyPart, revision: KeyPart) =>
    ["cast", workspaceId, "current-style", styleId, revision] as const,
  /** What a tournament renders, whatever is on air. */
  pinnedStyle: (workspaceId: KeyPart, tournamentId: KeyPart) =>
    ["cast", workspaceId, "pinned-style", tournamentId] as const,
  /** The colour of a community without one of its own. By the picture: another logo is another colour. */
  logoColor: (url: KeyPart) => ["cast-logo-color", url] as const,
  /** What stands in the middle of a transition: the uploaded picture, else the logo. */
  doorPicture: (assetUrl: KeyPart, logoUrl: KeyPart) => ["cast-door-picture", assetUrl, logoUrl] as const,
  obs: (workspaceId: KeyPart) => ["cast", workspaceId, "obs"] as const,
  /** What only the panel may know, as its own read brings it. */
  crew: (workspaceId: KeyPart) => ["cast", workspaceId, "crew"] as const,
  /** Whom the teams invite, for one player of that match: nobody who signs in after him may find it here. */
  invite: (workspaceId: KeyPart, encounterId: KeyPart, viewerId: KeyPart) =>
    ["cast", workspaceId, "invite", encounterId, viewerId] as const,
  /** One player's most played characters in the community. */
  characters: (workspaceId: KeyPart, discipline: KeyPart, userId: KeyPart) =>
    ["cast", workspaceId, "characters", discipline, userId] as const,
  /** The tournament's matches without their teams: enough to tell a final from a round. */
  rounds: (workspaceId: KeyPart, tournamentId: KeyPart) => ["cast", workspaceId, "rounds", tournamentId] as const,
  /** Under the shared prefix for its invalidation, but its own entry: the site keeps the match history in there too. */
  standings: (tournamentId: number, workspaceId: number) =>
    [...tournamentQueryKeys.standings(tournamentId, workspaceId), "cast"] as const,
  /** The players of one log as the result scene shows them, under that log's own prefix. */
  result: (logId: KeyPart) => [...encounterQueryKeys.matchDetail(logId), "cast"] as const,
  styles: (workspaceId: KeyPart) => ["cast", workspaceId, "styles"] as const,
  style: (workspaceId: KeyPart, styleId: KeyPart) => ["cast", workspaceId, "styles", styleId] as const,
  assets: (workspaceId: KeyPart) => ["cast", workspaceId, "assets"] as const,
  /** Every tournament's choice: one tournament's look is inherited by those after it. */
  tournamentStyles: (workspaceId: KeyPart) => ["cast", workspaceId, "tournament-style"] as const,
  tournamentStyle: (workspaceId: KeyPart, tournamentId: KeyPart) =>
    ["cast", workspaceId, "tournament-style", tournamentId] as const
};
