import { cache } from "react";

import { getActiveTournaments, getPublicWorkspaces } from "@/lib/site/public-data";
import { getFinishedTournaments } from "@/lib/tournament/finished";
import { displayStatus, getTournamentStatusMeta } from "@/lib/tournament/status";
import type { Tournament } from "@/types/tournament.types";

import { homeScope } from "./home-scope";

/** Champions under the feature, plus the one that leads the page when nothing is active. */
const FINISHED = 5;

export const isLive = (tournament: Tournament) =>
  getTournamentStatusMeta(displayStatus(tournament)).variant === "live";

/**
 * The tournaments every block of the home feed is cut from, read once per render: what is active in the viewed
 * scope (live first) and the newest finished ones with their champions (`null` when that read failed).
 */
export const homeFeed = cache(async () => {
  const { workspaceId, discipline } = await homeScope();
  const [activePage, workspaces, finished] = await Promise.all([
    getActiveTournaments(),
    getPublicWorkspaces(),
    getFinishedTournaments({ workspaceId, discipline, limit: FINISHED }).catch(() => null)
  ]);
  const active = activePage.results
    .filter(
      (tournament) =>
        (workspaceId === "all" || tournament.workspace_id === workspaceId) &&
        (discipline === null || tournament.discipline === discipline)
    )
    .sort((left, right) => Number(isLive(right)) - Number(isLive(left)));
  // The two reads can name the same tournament the moment one finishes: never list it twice.
  const done =
    finished?.filter((row) => !active.some((running) => running.id === row.tournament.id)) ?? null;
  return {
    active,
    /** The finished tournament that leads the page when nothing is active. */
    lead: active.length === 0 ? (done?.[0] ?? null) : null,
    /** A tournament whose standings name no first place yet has no champion to show. */
    champions: done?.slice(active.length === 0 ? 1 : 0).filter((row) => row.winner).slice(0, FINISHED - 1) ?? null,
    last: done?.[0]?.tournament ?? null,
    workspaces: new Map(workspaces.map((workspace) => [workspace.id, workspace]))
  };
});
