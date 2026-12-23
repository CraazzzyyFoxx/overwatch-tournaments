"use client";

import { useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import PlayerName from "@/components/PlayerName";
import { CardSurface } from "@/components/profile/atoms";
import TeamName from "@/components/TeamName";
import { useFormatter } from "@/lib/datetime/client";
import {
  PREDICTIONS_PER_PAGE,
  predictionLeaderboardQueryOptions,
  workspacePredictionLeaderboardQueryOptions
} from "@/lib/tournament/predictions-query";
import { tournamentTeamsQueryOptions } from "@/lib/tournament/teams-query";
import type { PaginatedResponse } from "@/types/pagination.types";
import type { Team } from "@/types/team.types";
import type {
  Tournament,
  TournamentPredictionRow,
  TournamentPredictions,
  WorkspacePredictionRow
} from "@/types/tournament.types";
import { DataPagination } from "@craazzzyyfoxx/admin-kit/ui/data-pagination";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";

import { TournamentPageState } from "../_components/TournamentPageState";
import {
  TournamentPredictionsSkeleton,
  TournamentPredictionTableSkeleton
} from "../_components/TournamentSkeletons";
import { UpdatingBadge } from "../_components/UpdatingBadge";
import { readViewParam, ViewSegment } from "../_components/ViewSegment";
import { useTournamentPredictions } from "../_hooks/useTournamentPredictions";
import { SectionLink } from "./_components/OverviewCards";
import { PickPoints } from "./_components/PickPoints";
import { SortableTable, type SortableColumn } from "./_components/SortableTable";

const TABS = ["tournament", "all"] as const;
/** Teams a place names before the rest fold into one line. */
const TOP_TEAMS = 5;

/** The podium predictions: this tournament's shares and table, and the community's all-time one. */
export default function TournamentPredictionsPage({
  tournament
}: Readonly<{ tournament: Tournament }>) {
  const t = useTranslations("tournamentDetail.predictions");
  const tab = readViewParam(useSearchParams(), "tab", TABS, "tournament");
  return (
    <section
      className="grid w-full min-w-0 max-w-full gap-4 *:min-w-0"
      aria-label={t("sectionTitle")}
    >
      <div className="flex">
        <ViewSegment
          param="tab"
          options={TABS.map((value) => ({ value, label: t(`tabs.${value}`) }))}
          defaultValue="tournament"
          label={t("tabsLabel")}
          hideOnMobile={false}
        />
      </div>
      {tab === "tournament" ? (
        <TournamentTab tournament={tournament} />
      ) : (
        <AllTimeTab workspaceId={tournament.workspace_id} />
      )}
    </section>
  );
}

function TournamentTab({ tournament }: Readonly<{ tournament: Tournament }>) {
  const t = useTranslations("tournamentDetail.predictions");
  const query = useTournamentPredictions(tournament.id);
  const teamsQuery = useQuery(tournamentTeamsQueryOptions(tournament));
  const { data } = query;

  if (!data || !teamsQuery.data) {
    const failed = [query, teamsQuery].filter((item) => !item.data && item.isError);
    return failed.length > 0 ? (
      <TournamentPageState
        state="initial-error"
        onRetry={() => failed.forEach((item) => void item.refetch())}
      />
    ) : (
      <TournamentPredictionsSkeleton />
    );
  }
  if (data.state !== "open" && data.total === 0) {
    return (
      <TournamentPageState
        state="empty"
        title={t("empty.title")}
        description={t("empty.description")}
      />
    );
  }

  const teams = new Map(teamsQuery.data.results.map((team) => [team.id, team]));
  const content = (
    <div className="grid gap-4 *:min-w-0">
      {query.isFetching && !query.isError ? <UpdatingBadge /> : null}
      <SharesCard
        predictions={data}
        teams={teams}
        overviewHref={`/tournaments/${tournament.slug}`}
      />
      {data.state === "open" ? (
        <TournamentPageState
          state="empty"
          title={t("tableHidden.title")}
          description={t("tableHidden.description")}
        />
      ) : (
        <TournamentTable tournamentId={tournament.id} predictions={data} teams={teams} />
      )}
    </div>
  );
  return query.isError ? (
    <TournamentPageState
      state="refresh-error"
      onRetry={() => void query.refetch()}
      isUpdating={query.isFetching}
    >
      {content}
    </TournamentPageState>
  ) : (
    content
  );
}

function SharesCard({
  predictions,
  teams,
  overviewHref
}: Readonly<{
  predictions: TournamentPredictions;
  teams: ReadonlyMap<number, Team>;
  overviewHref: string;
}>) {
  const t = useTranslations("tournamentDetail.predictions");
  const tPlace = useTranslations("kit.ui.place");
  const format = useFormatter();
  const { shares, total, places } = predictions;
  const percent = (count: number) =>
    format.number(total > 0 ? count / total : 0, { style: "percent", maximumFractionDigits: 0 });

  return (
    <CardSurface
      title={t("shares")}
      subtitle={t("total", { count: total })}
      action={
        shares === null ? (
          <SectionLink href={overviewHref}>{t("toOverview")}</SectionLink>
        ) : undefined
      }
    >
      {shares === null ? (
        <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("sharesHidden")}</p>
      ) : (
        <div className="grid gap-x-10 gap-y-6 md:auto-cols-fr md:grid-flow-col">
          {Array.from({ length: places }, (_, index) => {
            const place = index + 1;
            const rows = shares
              .filter((row) => row.place === place)
              .sort((left, right) => right.count - left.count);
            const rest = rows.slice(TOP_TEAMS);
            return (
              <section key={place} className="grid min-w-0 content-start gap-3">
                <Eyebrow as="h3">{tPlace("place", { place })}</Eyebrow>
                <ul className="grid gap-2.5">
                  {rows.slice(0, TOP_TEAMS).map((row) => (
                    <li
                      key={row.team_id}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1"
                    >
                      <TeamName team={teams.get(row.team_id)} className="text-caption" />
                      <span className="aqt-tnum text-caption font-semibold">
                        {percent(row.count)}
                      </span>
                      <span
                        aria-hidden
                        className="col-span-2 block h-1.5 overflow-hidden rounded-full bg-[color:var(--aqt-overlay-2)]"
                      >
                        <span
                          className="block h-full rounded-full bg-[color:var(--aqt-teal)]"
                          style={{ width: `${(row.count / rows[0].count) * 100}%` }}
                        />
                      </span>
                    </li>
                  ))}
                </ul>
                {rest.length > 0 ? (
                  <p className="aqt-tnum flex justify-between gap-3 text-caption text-[color:var(--aqt-fg-muted)]">
                    <span>{t("moreTeams", { count: rest.length })}</span>
                    <span>{percent(rest.reduce((sum, row) => sum + row.count, 0))}</span>
                  </p>
                ) : null}
              </section>
            );
          })}
        </div>
      )}
    </CardSurface>
  );
}

function TournamentTable({
  tournamentId,
  predictions,
  teams
}: Readonly<{
  tournamentId: number;
  predictions: TournamentPredictions;
  teams: ReadonlyMap<number, Team>;
}>) {
  const t = useTranslations("tournamentDetail.predictions");
  const tPlace = useTranslations("kit.ui.place");
  const [page, setPage] = useState(1);
  const query = useQuery(predictionLeaderboardQueryOptions(tournamentId, page));
  const scored = predictions.state === "finished";

  const columns: SortableColumn<TournamentPredictionRow>[] = [
    ...(scored ? [rankColumn<TournamentPredictionRow>()] : []),
    personColumn(t("table.person")),
    // Before the picks: on a phone those scroll off the edge, the score must not.
    ...(scored ? [pointsColumn<TournamentPredictionRow>(t("table.points"))] : []),
    ...Array.from({ length: predictions.places }, (_, index) => {
      const place = index + 1;
      return {
        key: `place-${place}`,
        label: tPlace("place", { place }),
        cell: (row: TournamentPredictionRow) => {
          const pick = row.picks.find((item) => item.place === place);
          if (!pick) return "—";
          return (
            <span className="flex min-w-0 items-center gap-2">
              <TeamName team={teams.get(pick.team_id)} size="xs" nameClassName="max-w-[12rem]" />
              {pick.points === null ? null : <PickPoints points={pick.points} />}
            </span>
          );
        }
      };
    })
  ];

  return (
    <PredictionTable
      query={query}
      page={page}
      onPageChange={setPage}
      columns={columns}
      label={t("table.label")}
      empty={
        <TournamentPageState
          state="empty"
          title={t("empty.title")}
          description={t("empty.description")}
        />
      }
    />
  );
}

function AllTimeTab({ workspaceId }: Readonly<{ workspaceId: number }>) {
  const t = useTranslations("tournamentDetail.predictions");
  const [page, setPage] = useState(1);
  const query = useQuery(workspacePredictionLeaderboardQueryOptions(workspaceId, page));

  const columns: SortableColumn<WorkspacePredictionRow>[] = [
    rankColumn(),
    personColumn(t("table.person")),
    pointsColumn(t("table.points")),
    {
      key: "tournaments",
      label: t("table.tournaments"),
      title: t("table.tournamentsHint"),
      numeric: true,
      cell: (row) => row.tournaments
    },
    {
      key: "champions",
      label: t("table.champions"),
      title: t("table.championsHint"),
      numeric: true,
      cell: (row) => row.champions
    }
  ];

  return (
    <PredictionTable
      query={query}
      page={page}
      onPageChange={setPage}
      columns={columns}
      label={t("table.allTimeLabel")}
      empty={
        <TournamentPageState
          state="empty"
          title={t("allTimeEmpty.title")}
          description={t("allTimeEmpty.description")}
        />
      }
    />
  );
}

type LeaderboardRow = Pick<TournamentPredictionRow, "rank" | "person" | "points">;

/** The rank is the server's: equal points share a place, so it is never the row's number. */
function rankColumn<R extends LeaderboardRow>(): SortableColumn<R> {
  return {
    key: "rank",
    label: "#",
    className: "aqt-tnum w-12 text-[color:var(--aqt-fg-faint)]",
    cell: (row) => row.rank
  };
}

function personColumn<R extends LeaderboardRow>(label: string): SortableColumn<R> {
  return {
    key: "person",
    label,
    className: "w-full",
    cell: (row) => (
      <PlayerName display={row.person} className="max-w-[9rem] text-caption sm:max-w-[16rem]" />
    )
  };
}

function pointsColumn<R extends LeaderboardRow>(label: string): SortableColumn<R> {
  return {
    key: "points",
    label,
    numeric: true,
    cell: (row) => <span className="font-semibold">{row.points}</span>
  };
}

function PredictionTable<R extends LeaderboardRow>({
  query,
  page,
  onPageChange,
  columns,
  label,
  empty
}: Readonly<{
  query: UseQueryResult<PaginatedResponse<R>>;
  page: number;
  onPageChange: (page: number) => void;
  columns: readonly SortableColumn<R>[];
  label: string;
  empty: ReactNode;
}>) {
  if (!query.data) {
    return query.isError ? (
      <TournamentPageState state="initial-error" onRetry={() => void query.refetch()} />
    ) : (
      <TournamentPredictionTableSkeleton />
    );
  }
  if (query.data.total === 0) return empty;

  const rows = query.data.results.map((row, index) => ({ ...row, index }));
  const content = (
    <CardSurface flush>
      <SortableTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.index}
        defaultSort={{ key: "rank", ascending: true }}
        label={label}
        empty=""
        numbered={false}
      />
      <DataPagination
        page={page}
        totalPages={Math.ceil(query.data.total / PREDICTIONS_PER_PAGE)}
        onPageChange={onPageChange}
        pending={query.isPlaceholderData}
        className="border-t border-[color:var(--aqt-border)] p-4"
      />
    </CardSurface>
  );
  return query.isError ? (
    <TournamentPageState
      state="refresh-error"
      onRetry={() => void query.refetch()}
      isUpdating={query.isFetching}
    >
      {content}
    </TournamentPageState>
  ) : (
    content
  );
}
