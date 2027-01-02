"use client";

import { useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useDebounce } from "use-debounce";

import { byUrgency, isAbandoned, playDays, playedAt } from "@/app/balancer/mix/mix-activity";
import { MixStage, OPEN_REFRESH_MS } from "@/app/balancer/mix/MixStage";
import { PickupCreateMixDialog } from "@/app/balancer/mix/PickupCreateMixDialog";
import { MixLeaders, MyMixes, PickupRatingTable } from "@/app/balancer/mix/PickupLeaderboard";
import { MixHistory } from "@/app/balancer/mix/PickupMixList";
import { OPEN_MIXES } from "@/app/balancer/mix/pickup-chrome";
import { canWriteMix } from "@/app/balancer/mix/pickup-lineup";
import {
  LEADERBOARD_MIN_GAMES,
  mergeMixStats,
  sinceFor,
  type RatedPlayer,
  type StatsPeriodKey
} from "@/app/balancer/mix/pickup-stats";
import { readErrors, useMixHistory } from "@/app/balancer/mix/useMixHistory";
import { BackLink } from "@/components/site/BackLink";
import { SectionStack } from "@/components/site/open-layout";
import { PageHero } from "@/components/site/PageHero";
import { useSignIn } from "@/components/site/SiteSidebar";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Dialog } from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { PageStateCard } from "@/components/ui/page-state-card";
import { GameScopeControl } from "@/components/workspace/GameScopeControl";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { useGameDescriptors } from "@/hooks/useGameDescriptors";
import { useGameScope } from "@/hooks/useGameScope";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { usePermissions } from "@/hooks/usePermissions";
import { useFormatter } from "@/lib/datetime/client";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { showsGameMarks } from "@/lib/site/discipline-scope";
import { cn } from "@/lib/utils";
import { WordedError } from "@/lib/worded-error";
import {
  customGameKeys,
  customGameService,
  type CustomGameListItem,
  type MixListPage
} from "@/services/custom-game.service";
import { useWorkspaceStore } from "@/stores/workspace.store";

/** The communities named beside "when is the next one". */
const HOSTS = 3;

/** Which mixes are open and how far each has got. */
const progressOf = (page: MixListPage) => page.items.map((game) => `${game.id}:${game.matches_count}`).join();

/**
 * The mixes hub: the mix that is on now with a way into it, or the last one and when the next is likely; who is
 * winning and where the reader stands; every mix that is over by month. The entry point for hosting one: opening or
 * starting a mix both leave this page for `/balancer/mix/[gameId]`.
 *
 * A multi page (spec §5): every game under "all games", one game under a game (`?discipline=` or the scope), and
 * under the "all communities" scope every community in the public directory or the viewer's own, where each one is
 * read on its own and the results are joined here (history by id, the scoreboard by player). An invalid or empty game
 * resolution makes no request.
 *
 * A host who forgets to close a mix leaves it open for good, so an open mix nothing has happened in for two days
 * (`isAbandoned`) is not "now": it goes to the history, where its host can close it.
 * `?view=rating` is the full scoreboard, a page of its own under this one.
 */
export default function BalancerPickupListPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const t = useTranslations("mixes");
  const format = useFormatter();
  const now = useMinuteClock();
  const signIn = useSignIn();
  const workspaceId = useWorkspaceStore((state) => state.currentWorkspaceId);
  const statsScope = useWorkspaceStore((state) => state.statsScope);
  const hostWorkspaceId = useWorkspaceStore((state) => state.hostLockedWorkspaceId);
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const workspacesLoading = useWorkspaceStore((state) => state.isLoading);
  const all = statsScope === "all" && hostWorkspaceId == null;
  const { user: profile, status: authStatus } = useAuthProfile();
  const memberOf = new Set(profile?.workspaces.map((membership) => membership.workspace_id));
  // Every community is read on its own, so "all" must stay small: the directory (backend `_is_listed`) plus the
  // viewer's own -- which is the switcher list itself for everyone but a superuser, whose list is every workspace.
  // ponytail: O(listed + own) requests per panel; a cross-workspace list/stats read makes it O(1) if the directory grows.
  const visibleWorkspaces = workspaces.filter((workspace) =>
    all
      ? (!workspace.is_hidden && workspace.verification_status !== "unverified") || memberOf.has(workspace.id)
      : workspace.id === (hostWorkspaceId ?? workspaceId)
  );
  const workspaceIds = visibleWorkspaces.map((workspace) => workspace.id);
  const gameScope = useGameScope();
  const resolution = gameScope.resolution;
  // `null` = every game. Only a game narrows the directory; invalid/empty resolutions never reach a request.
  const discipline = gameScope.game;
  const browsable = resolution?.game.kind === "all" || resolution?.game.kind === "game";
  const descriptors = useGameDescriptors();
  const gameMarks =
    resolution !== null && showsGameMarks(resolution, gameScope.games ?? []) ? descriptors : undefined;
  // Under "all communities" every row and card names its community; one community is said once, in the hero.
  const communities = all ? new Map(visibleWorkspaces.map((workspace) => [workspace.id, workspace])) : undefined;
  const ontology =
    useDisciplineMetadata(all ? "all" : (hostWorkspaceId ?? workspaceId ?? "all"), discipline).data ?? null;
  const { canAccessPermission, isSuperuser } = usePermissions();
  const creationWorkspaces = visibleWorkspaces.filter(
    (workspace) =>
      canAccessPermission("custom_game.create", workspace.id) &&
      (discipline === null ? workspace.disciplines_enabled.length > 0 : workspace.disciplines_enabled.includes(discipline))
  );
  const canEdit = creationWorkspaces.length > 0;
  const [createOpen, setCreateOpen] = useState(false);
  const rating = searchParams.get("view") === "rating";
  const viewerIds = profile?.linkedPlayers.map((player) => player.playerId) ?? [];
  const pending = workspacesLoading || resolution === null;
  // The full scoreboard shows no mix and no totals.
  const directory = browsable && !rating;

  const openQueries = useQueries({
    queries: visibleWorkspaces.map((workspace) => {
      const queryKey = customGameKeys.list(workspace.id, discipline, OPEN_MIXES);
      return {
        queryKey,
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          const page = await customGameService.list(workspace.id, discipline, OPEN_MIXES, { signal });
          const before = queryClient.getQueryData<MixListPage>(queryKey);
          // Of the community's reads only this one is polled: once a mix leaves it or records a match, the history and
          // the scoreboard have moved as well. Whatever is on its way already (this read too) is left alone.
          if (before && progressOf(before) !== progressOf(page)) {
            void queryClient.invalidateQueries({
              queryKey: customGameKeys.all(workspace.id),
              predicate: (query) => query.state.fetchStatus !== "fetching"
            });
          }
          return page;
        },
        enabled: directory,
        refetchInterval: OPEN_REFRESH_MS,
      };
    }),
  });
  const openGames = openQueries.flatMap((query) => query.data?.items ?? []);
  const openLoading = pending || openQueries.some((query) => query.isLoading);
  // The clock is missing only before hydration, when nothing has been read yet.
  const abandoned = openGames.filter((game) => now !== null && isAbandoned(game, now));
  const running = openLoading ? [] : openGames.filter((game) => !abandoned.includes(game)).sort(byUrgency);

  const [search, setSearch] = useState("");
  const [query] = useDebounce(search.trim(), 300);
  const history = useMixHistory({ workspaceIds, discipline, q: query, enabled: directory });
  // The history's own first pages whatever is searched for: the last mix played and the day mixes usually fall on.
  const recent = useMixHistory({ workspaceIds, discipline, q: "", enabled: directory });
  const finished = [...recent.items, ...abandoned].sort((a, b) => playedAt(b) - playedAt(a));
  // An abandoned mix joins the search and the pages already loaded: older ones wait for their page. One just closed
  // can still be in the open list when the history already has it.
  const complete = !history.hasMore && !history.loadingMore && !history.error;
  const oldestLoaded = complete ? 0 : (history.items.at(-1)?.id ?? 0);
  const listed = new Set(history.items.map((game) => game.id));
  const historyRows = [
    ...history.items,
    ...abandoned.filter(
      (game) =>
        !listed.has(game.id) &&
        game.id > oldestLoaded &&
        `${game.name}\n${game.host_display_name ?? ""}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())
    ),
  ].sort((a, b) => playedAt(b) - playedAt(a) || b.id - a.id);

  const [period, setPeriod] = useState<StatsPeriodKey>("all");
  // Pinned to the period, not recomputed per render: a `since` that drifted
  // with the clock would be a new query key every render.
  const since = useMemo(() => sinceFor(period, new Date()), [period]);
  // Stats 422 `discipline_not_enabled` for a game the community does not run; such a community scores nothing for it.
  const scoredWorkspaces =
    discipline === null
      ? visibleWorkspaces
      : visibleWorkspaces.filter((workspace) => workspace.disciplines_enabled.includes(discipline));
  const scoredIds = scoredWorkspaces.map((workspace) => workspace.id);
  // The hero always counts all time; the scoreboard follows the period (the same request when it is all time).
  const totalsQueries = useQueries({
    queries: scoredWorkspaces.map((workspace) => ({
      queryKey: customGameKeys.stats(workspace.id, null, discipline ?? undefined),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        customGameService.stats(workspace.id, null, discipline ?? undefined, { signal }),
      enabled: directory,
      staleTime: 60_000,
    })),
  });
  const boardQueries = useQueries({
    queries: scoredWorkspaces.map((workspace) => ({
      queryKey: customGameKeys.stats(workspace.id, since, discipline ?? undefined),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        customGameService.stats(workspace.id, since, discipline ?? undefined, { signal }),
      enabled: browsable,
      staleTime: 60_000,
    })),
  });

  // No community running the game is a ready, empty answer, not an endless load.
  const totalsReady = !pending && totalsQueries.every((query) => query.data !== undefined);
  const everyone = totalsReady
    ? mergeMixStats(totalsQueries.map((query, index) => ({ workspaceId: scoredIds[index], stats: query.data! })))
    : [];
  const totals = totalsReady
    ? {
        mixes: totalsQueries.reduce((sum, query) => sum + (query.data?.mixes ?? 0), 0),
        matches: totalsQueries.reduce((sum, query) => sum + (query.data?.matches ?? 0), 0),
        players: everyone.length,
      }
    : null;
  const hosts = all
    ? scoredWorkspaces
        .map((workspace, index) => ({ workspace, mixes: totalsQueries[index].data?.mixes ?? 0 }))
        .filter(({ mixes }) => mixes > 0)
        .sort((a, b) => b.mixes - a.mixes)
        .slice(0, HOSTS)
        .map(({ workspace }) => workspace)
    : [];
  const boardReady = !pending && boardQueries.every((query) => query.data !== undefined);
  const rated = boardReady
    ? mergeMixStats(boardQueries.map((query, index) => ({ workspaceId: scoredIds[index], stats: query.data! })))
    : [];
  const ranked = rated.filter((player) => player.games >= LEADERBOARD_MIN_GAMES);
  const isViewer = (player: RatedPlayer) => player.playerId !== null && viewerIds.includes(player.playerId);
  const viewer = rated.find(isViewer) ?? null;
  const board = {
    ranked,
    viewer,
    loading: pending || (!boardReady && !boardQueries.some((query) => query.isError)),
    error: readErrors(boardQueries),
    onRetry: () => {
      for (const query of boardQueries) if (query.isError) void query.refetch();
    },
    period,
    onPeriodChange: setPeriod,
    allCommunities: all && visibleWorkspaces.length > 1,
    ontology: discipline === null ? null : ontology,
  };

  const viewHref = (next: "mixes" | "rating") => {
    const params = new URLSearchParams(searchParams.toString());
    if (next === "rating") params.set("view", "rating");
    else params.delete("view");
    const rest = params.toString();
    return rest ? `/balancer/mix?${rest}` : "/balancer/mix";
  };

  // A copy starts from a mix already on screen: the open ones and the history pages loaded so far.
  const loadedGames = [...openGames, ...history.items];
  const createGame = useMutation({
    mutationFn: (input: {
      workspaceId: number;
      discipline: string;
      name: string;
      cloneFromGameId: number | null;
      startsAt: string | null;
    }) => {
      if (!creationWorkspaces.some((workspace) => workspace.id === input.workspaceId)) {
        throw new WordedError(t("create.workspaceRequired"));
      }
      if (input.cloneFromGameId != null && !loadedGames.some((game) =>
        game.id === input.cloneFromGameId && game.workspace_id === input.workspaceId && game.discipline === input.discipline
      )) {
        throw new WordedError(t("create.sourceRequired"));
      }
      return customGameService.create(
        input.workspaceId,
        input.discipline,
        input.name,
        input.cloneFromGameId,
        input.startsAt
      );
    },
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: customGameKeys.lists(created.workspace_id) });
      router.push(`/balancer/mix/${created.id}`);
    },
    // The dialog keeps the entries and says why.
    meta: { suppressErrorToast: true }
  });
  const closeGame = useMutation({
    mutationFn: (game: CustomGameListItem) => customGameService.close(game.workspace_id, game.id),
    onSuccess: (closed) => {
      // Its own page as well: it is read-only from now on.
      void queryClient.invalidateQueries({ queryKey: customGameKeys.all(closed.workspace_id) });
      notify.success(t("toast.mixClosed"));
    },
    meta: { errorTitle: t("failed.close"), errorRow: (game: CustomGameListItem) => game.id }
  });

  if (!all && workspaceId == null && hostWorkspaceId == null) {
    return (
      <div className="flex flex-1 items-center justify-center py-12">
        <PageStateCard
          state="empty"
          headingLevel={1}
          title={t("chooseWorkspace")}
          description={t("workspaceHint")}
          className="w-full max-w-md"
        />
      </div>
    );
  }

  const totalsFailed = totalsQueries.some((query) => query.isError);
  const signedIn = authStatus === "authenticated";
  const guest = authStatus === "anonymous" || authStatus === "error";
  const nothingYet = !openLoading && openGames.length === 0;
  const historyLoading = pending || history.loading;
  // Nobody here has ever run a mix: a board of nobody would only say so a second time.
  const untouched = nothingYet && !historyLoading && !history.error && query === "" && history.items.length === 0;

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHero
        eyebrow={rating ? <BackLink href={viewHref("mixes")}>{t("title")}</BackLink> : undefined}
        title={rating ? t("leaderboard.title") : t("title")}
        actions={
          canEdit && browsable && !rating ? (
            <Button size="lg" className="px-5" onClick={() => setCreateOpen(true)}>
              <Plus className="size-4" aria-hidden="true" />
              {t("createAction")}
            </Button>
          ) : null
        }
        lede={
          rating
            ? t("leaderboard.ranking")
            : browsable && !totalsFailed && totals && totals.mixes > 0
              ? t("hero.summary", { mixes: totals.mixes, matches: totals.matches, players: totals.players })
              : undefined
        }
      />

      {resolution && !browsable ? (
        <GameScopeControl scope={gameScope} variant="multi" />
      ) : rating ? (
        <PickupRatingTable {...board} />
      ) : (
        <SectionStack>
          <MixStage
            games={running}
            last={finished.find((game) => game.last_match_at !== null) ?? null}
            days={playDays(finished, format)}
            hosts={hosts}
            loading={openLoading || recent.loading}
            error={readErrors(openQueries)}
            onRetry={() => {
              for (const query of openQueries) if (query.isError) void query.refetch();
            }}
            communities={communities}
            gameMarks={gameMarks}
          />
          {untouched ? null : (
            <div
              className={cn(
                "grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-[var(--section-gap)]",
                !board.error && "lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]"
              )}
            >
              <MixLeaders {...board} fullHref={viewHref("rating")} />
              {board.error ? null : (
                <MyMixes
                  ranked={ranked}
                  viewer={viewer}
                  loading={board.loading || (!signedIn && !guest)}
                  ontology={board.ontology}
                  onAllTime={everyone.some(isViewer) ? () => setPeriod("all") : null}
                  onSignIn={guest ? signIn : null}
                />
              )}
            </div>
          )}
          <MixHistory
            items={historyRows}
            loading={historyLoading}
            updating={history.updating}
            error={readErrors([gameScope]) ?? history.error}
            onRetry={() => {
              if (gameScope.isError) gameScope.refetch();
              history.retry();
            }}
            hasMore={history.hasMore}
            loadingMore={history.loadingMore}
            onLoadMore={history.loadMore}
            search={search}
            onSearchChange={setSearch}
            query={query}
            nothingYet={nothingYet}
            canEdit={canEdit}
            onCreateGame={() => setCreateOpen(true)}
            canClose={(game) => canWriteMix(game, profile?.id ?? null, isSuperuser)}
            closing={closeGame.isPending}
            onClose={(game) => closeGame.mutate(game)}
            communities={communities}
            gameMarks={gameMarks}
          />
        </SectionStack>
      )}

      <Dialog open={createOpen} onOpenChange={(open) => setCreateOpen(open || createGame.isPending)}>
        {createOpen && gameScope.games ? (
          <PickupCreateMixDialog
            games={loadedGames}
            workspaces={creationWorkspaces}
            disciplines={gameScope.games}
            fixedDiscipline={discipline}
            scopedWorkspaceId={all ? null : (hostWorkspaceId ?? workspaceId)}
            creating={createGame.isPending}
            onCreate={async (name, cloneFromGameId, creationWorkspaceId, creationDiscipline, startsAt) => {
              await createGame.mutateAsync({
                workspaceId: creationWorkspaceId,
                discipline: creationDiscipline,
                name,
                cloneFromGameId,
                startsAt
              });
            }}
            onClose={() => setCreateOpen(false)}
          />
        ) : null}
      </Dialog>
    </div>
  );
}
