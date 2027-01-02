import { adminQueryKeys } from "@/lib/admin/query-keys";
import { analyticsQueryKeys } from "@/lib/analytics/query-keys";
import { balancerQueryKeys } from "@/lib/balancer/query-keys";
import { getTournamentWorkspaceQueryKeys } from "@/lib/tournament/workspace-query-keys";
import { notificationQueryKeys } from "@/lib/notifications/query-keys";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { disciplineQueryKeys } from "@/lib/site/discipline-query-keys";
import { customGameKeys } from "@/services/custom-game.service";
import { workspacePlayerKeys } from "@/services/workspace-player.service";

/**
 * The invalidation vocabulary: WHAT went stale, never WHY.
 *
 * Mirrors `backend/shared/realtime/resources.json`; `lib/realtime/resources.test.ts`
 * asserts this union and `RESOURCE_QUERY_KEYS` are exactly the manifest, so a
 * resource cannot be published without the client knowing which queries it
 * stales, and a mapping cannot outlive its resource.
 *
 * Every key below is one an existing consumer already addressed — this table
 * collected the five per-hook reason maps that disagreed with each other, it
 * did not invent a key space.
 */
export type RealtimeResource =
  | "tournament.detail"
  | "tournament.stages"
  | "tournament.encounters"
  | "tournament.standings"
  | "tournament.teams"
  | "tournament.structure"
  | "tournament.flow"
  | "tournament.odds"
  | "tournament.registrations"
  | "tournament.registration_form"
  | "tournament.streams"
  | "workspace.detail"
  | "workspace.logs"
  | "workspace.pickup_mix"
  | "workspace.subscriptions"
  | "workspace.analytics_jobs"
  | "user.notifications";

/**
 * Identity a query key needs beyond the scope id.
 *
 * `workspaceId` — most tournament keys are workspace-scoped; before the
 * workspace is known those keys cannot be built at all.
 * `detailRef` — the public overview query stays keyed by the URL ref (slug or
 * legacy id) for its whole lifecycle, see `tournamentQueryKeys.detail`.
 * `tournamentId` — for a workspace-scoped resource whose consumer ALSO holds a
 * tournament-scoped key (the log console is mounted per tournament but its
 * signal is workspace-wide).
 */
export type ResourceKeyContext = {
  workspaceId?: number | null;
  detailRef?: string | number;
  tournamentId?: number | null;
};

type KeyBuilder = (scopeId: number, ctx: ResourceKeyContext) => readonly (readonly unknown[])[];

/** The community's all-time prediction table: a finish, a corrected result or a hidden tournament moves it. */
const allTimePredictions = (ctx: ResourceKeyContext) =>
  ctx.workspaceId == null
    ? []
    : [tournamentQueryKeys.workspacePredictionLeaderboards(ctx.workspaceId)];

/** Whatever opens or closes a prediction hides or shows the title odds. */
const predictionsAndOdds = (id: number) => [
  tournamentQueryKeys.predictions(id),
  tournamentQueryKeys.odds(id)
];

export const RESOURCE_QUERY_KEYS: Record<RealtimeResource, KeyBuilder> = {
  "tournament.detail": (id, ctx) => [
    tournamentQueryKeys.detail(ctx.detailRef ?? id),
    // The admin metadata read is the same server read and embeds the same live
    // participants_count / registrations_count.
    getTournamentWorkspaceQueryKeys(id).tournament,
    // Finishing the tournament settles them, and gives its players their teams' final places.
    ...predictionsAndOdds(id),
    tournamentQueryKeys.playerStats(id),
    ...allTimePredictions(ctx),
  ],
  "tournament.stages": (id) => [getTournamentWorkspaceQueryKeys(id).stages],
  // The `["ffa", id]` prefix covers both the stage list and every single-lobby
  // key: an FFA result is a group-wide move, so nothing under it survives one.
  "tournament.encounters": (id) => [
    tournamentQueryKeys.encounters(id),
    getTournamentWorkspaceQueryKeys(id).encounters,
    tournamentQueryKeys.ffaAll(id),
    // The first match closes them.
    ...predictionsAndOdds(id),
  ],
  "tournament.standings": (id, ctx) => [
    tournamentQueryKeys.standings(id),
    // Every node's results are recomputed with the standings, and no `tournament.flow` names that.
    tournamentQueryKeys.flow(id),
    ...predictionsAndOdds(id),
    ...allTimePredictions(ctx),
    tournamentQueryKeys.characterPlaytime(id),
    tournamentQueryKeys.playerStats(id),
    tournamentQueryKeys.moments(id),
    getTournamentWorkspaceQueryKeys(id).standings,
    getTournamentWorkspaceQueryKeys(id).standingsTable,
    tournamentQueryKeys.ffaAll(id),
  ],
  "tournament.teams": (id) => [
    tournamentQueryKeys.teams(id),
    tournamentQueryKeys.playerStats(id),
    getTournamentWorkspaceQueryKeys(id).teams,
    ...predictionsAndOdds(id),
    // The balancer page reads the same materialized rows.
    balancerQueryKeys.publicBalance(id),
  ],
  "tournament.structure": (id, ctx) => [
    tournamentQueryKeys.detail(ctx.detailRef ?? id),
    tournamentQueryKeys.teams(id),
    tournamentQueryKeys.standings(id),
    // A result that draws the next Swiss round publishes this instead of `tournament.standings`.
    tournamentQueryKeys.flow(id),
    tournamentQueryKeys.characterPlaytime(id),
    tournamentQueryKeys.playerStats(id),
    tournamentQueryKeys.encounters(id),
    getTournamentWorkspaceQueryKeys(id).tournament,
    getTournamentWorkspaceQueryKeys(id).stages,
    getTournamentWorkspaceQueryKeys(id).pickBanRules,
    getTournamentWorkspaceQueryKeys(id).standings,
    getTournamentWorkspaceQueryKeys(id).standingsTable,
    getTournamentWorkspaceQueryKeys(id).encounters,
    getTournamentWorkspaceQueryKeys(id).teams,
    // Generating or regenerating an FFA stage gives its lobbies new ids.
    tournamentQueryKeys.ffaAll(id),
    ...predictionsAndOdds(id),
    ...allTimePredictions(ctx),
  ],
  // A node's status moved: the flow graph in both its public and admin keys, and the tournament read whose
  // `flow_nodes` and derived `status` changed with it.
  "tournament.flow": (id, ctx) => [
    tournamentQueryKeys.detail(ctx.detailRef ?? id),
    tournamentQueryKeys.flow(id),
    // A completed formation opens them.
    ...predictionsAndOdds(id),
    getTournamentWorkspaceQueryKeys(id).tournament,
    adminQueryKeys.tournamentFlow(id),
  ],
  "tournament.odds": (id) => [tournamentQueryKeys.odds(id)],
  "tournament.registrations": (id, ctx) => [
    tournamentQueryKeys.detail(ctx.detailRef ?? id),
    getTournamentWorkspaceQueryKeys(id).tournament,
    balancerQueryKeys.registrations(id),
    ...(ctx.workspaceId == null
      ? []
      : [
          tournamentQueryKeys.registration(ctx.workspaceId, id),
          tournamentQueryKeys.registrationsList(ctx.workspaceId, id),
          tournamentQueryKeys.registrationTeams(ctx.workspaceId, id),
        ]),
  ],
  // Deliberately narrow: admin configuration a signup does not touch. It used
  // to ride along with every registration write — ~2500 reads a day on prod
  // against 9 actual edits.
  "tournament.registration_form": (id, ctx) =>
    ctx.workspaceId == null ? [] : [tournamentQueryKeys.registrationForm(ctx.workspaceId, id)],
  "tournament.streams": (id) => [tournamentQueryKeys.streams(id)],
  // The settings pages and every grid reader share the first key (useWorkspaceRead).
  "workspace.detail": (id) => [
    adminQueryKeys.workspace(id),
    disciplineQueryKeys.list(id),
    disciplineQueryKeys.metadataAll(id),
  ],
  "workspace.logs": (id, ctx) => [
    adminQueryKeys.workspaceLogHistory(id),
    // The console is mounted per tournament but the parser's signal is
    // workspace-wide, so the tournament-scoped variant of the same key only
    // exists when a tournament is in context (TournamentLogsTab).
    ...(ctx.tournamentId == null ? [] : [getTournamentWorkspaceQueryKeys(ctx.tournamentId).logHistory]),
    // A mix match log binds (or fails to bind) a stats match the mix history row shows.
    customGameKeys.all(id),
  ],
  "workspace.pickup_mix": (id) => [customGameKeys.all(id), workspacePlayerKeys.all(id)],
  "workspace.subscriptions": () => [adminQueryKeys.subscriptions()],
  "workspace.analytics_jobs": (id) => [
    analyticsQueryKeys.activeJob(id),
    analyticsQueryKeys.all(),
    analyticsQueryKeys.standingsDistributionAll(),
    analyticsQueryKeys.matchQualityAll(),
  ],
  "user.notifications": () => [notificationQueryKeys.list()],
};

/** Read by `readAfresh`: a first read from before the event would show odds the server withholds by now. */
export const startsOver = (key: readonly unknown[], scopeId: number): boolean =>
  JSON.stringify(key) === JSON.stringify(tournamentQueryKeys.odds(scopeId));

/** Every key the named resources stale, de-duplicated by serialized key. */
export function resourceQueryKeys(
  resources: Iterable<RealtimeResource>,
  scopeId: number,
  ctx: ResourceKeyContext = {},
): readonly (readonly unknown[])[] {
  const seen = new Map<string, readonly unknown[]>();
  for (const resource of resources) {
    const build = RESOURCE_QUERY_KEYS[resource];
    if (!build) {
      continue;
    }
    for (const key of build(scopeId, ctx)) {
      seen.set(JSON.stringify(key), key);
    }
  }
  return [...seen.values()];
}
