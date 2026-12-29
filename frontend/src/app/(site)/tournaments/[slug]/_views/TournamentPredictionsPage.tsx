"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import PlayerName from "@/components/PlayerName";
import { CardSurface } from "@/components/profile/atoms";
import { BlankPodium, Podium } from "@/components/site/Podium";
import TeamName, { TeamLogo } from "@/components/TeamName";
import { PlaceBadge } from "@/components/ui/place-badge";
import { useFormatter } from "@/lib/datetime/client";
import { formatPercent } from "@/lib/format";
import {
  PREDICTIONS_PER_PAGE,
  predictionLeaderboardQueryOptions,
  workspacePredictionLeaderboardQueryOptions
} from "@/lib/tournament/predictions-query";
import { tournamentStandingsQueryOptions } from "@/lib/tournament/standings-query";
import { cn } from "@/lib/utils";
import type { PaginatedResponse } from "@/types/pagination.types";
import type { Team } from "@/types/team.types";
import type {
  Standings,
  Tournament,
  TournamentPredictionRow,
  TournamentPredictions
} from "@/types/tournament.types";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { DataPagination } from "@craazzzyyfoxx/admin-kit/ui/data-pagination";

import { TournamentPageState } from "../_components/TournamentPageState";
import {
  PREDICTIONS_GRID,
  TournamentPredictionListSkeleton,
  TournamentPredictionsSkeleton
} from "../_components/TournamentSkeletons";
import { UpdatingBadge } from "../_components/UpdatingBadge";
import { readViewParam, ViewSegment } from "../_components/ViewSegment";
import { usePredictionTeams, useTournamentPredictions } from "../_hooks/useTournamentPredictions";
import { PickPoints } from "./_components/PickPoints";
import { PredictionCard } from "./_components/PredictionCard";
import {
  endsInStandings,
  finalPodium,
  votedPodium,
  type PodiumStep
} from "./tournamentPredictions.model";

const TABS = ["tournament", "all"] as const;
/** Teams listed under a step before the rest fold into one line. */
const LISTED = 5;
/** The medal's colour on the number of a predicted place. */
const PLACE_COLOR = [
  "text-[color:var(--aqt-medal-gold)]",
  "text-[color:var(--aqt-medal-silver)]",
  "text-[color:var(--aqt-medal-bronze)]"
];

type Teams = ReadonlyMap<number, Team>;

/** The podium predictions: this tournament's podium beside everybody's picks, and the community's all-time list. */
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
  const { data } = query;
  const teamsQuery = usePredictionTeams(tournament, data?.team_ids ?? []);
  const { teams } = teamsQuery;
  // The real places. Not the teams' own `placement`: neither a result nor its correction refreshes that read.
  const ended = data?.state === "finished" && data.total > 0 && endsInStandings(tournament);
  const standingsQuery = useQuery({
    ...tournamentStandingsQueryOptions(tournament),
    enabled: ended
  });
  const failed = [query, teamsQuery, ...(ended ? [standingsQuery] : [])].filter(
    (item) => item.isError
  );
  const retry = () => failed.forEach((item) => void item.refetch());

  if (!data || !teams) {
    return failed.length > 0 ? (
      <TournamentPageState state="initial-error" error={failed.map((item) => item.error)} onRetry={retry} />
    ) : (
      <TournamentPredictionsSkeleton />
    );
  }
  const { second } = data;
  const expected = second?.state === "expected";
  const nobodyFirst = data.state !== "open" && data.total === 0;
  if (nobodyFirst && (!second || expected)) {
    return (
      <TournamentPageState
        state="empty"
        title={t("empty.title")}
        description={t(expected ? "second.expected" : "empty.description")}
      />
    );
  }

  const first = nobodyFirst ? (
    // Only the second prediction was made: a list with no podium of the first beside it.
    second?.state === "open" ? null : (
      <TournamentPeople tournamentId={tournament.id} teams={teams} />
    )
  ) : (
    <div className={PREDICTIONS_GRID}>
      {query.isFetching && !query.isError ? <UpdatingBadge /> : null}
      {data.shares === null ? (
        <CardSurface title={t("openPodium")} subtitle={t("total", { count: data.total })}>
          <BlankPodium places={data.places} />
          <div className="grid justify-items-center gap-3 pt-4.5 text-center">
            <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("sharesHidden")}</p>
            <Button asChild>
              <HoverPrefetchLink href={`/tournaments/${tournament.slug}`}>
                {t("predict")}
              </HoverPrefetchLink>
            </Button>
          </div>
        </CardSurface>
      ) : (
        <PodiumCard
          predictions={data}
          standings={ended ? standingsQuery.data : undefined}
          teams={teams}
        />
      )}
      {data.state === "open" ? (
        <CardSurface title={t(data.mine ? "myTitle" : "all")} flush>
          {data.mine ? (
            <Picks
              picks={data.mine.picks}
              teams={teams}
              className="border-b border-[color:var(--aqt-border)] px-4.5 py-3"
            />
          ) : null}
          <p className="px-4.5 py-4 text-caption text-[color:var(--aqt-fg-muted)]">
            {t("othersHidden")}
          </p>
        </CardSurface>
      ) : (
        <TournamentPeople tournamentId={tournament.id} teams={teams} />
      )}
    </div>
  );
  const content = second ? (
    <div className="grid gap-4 *:min-w-0">
      {expected ? (
        <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("second.expected")}</p>
      ) : (
        <PredictionCard tournament={tournament} linked={false} />
      )}
      {first}
    </div>
  ) : (
    first
  );
  return failed.length > 0 ? (
    <TournamentPageState
      state="refresh-error"
      onRetry={retry}
      isUpdating={failed.some((item) => item.isFetching)}
    >
      {content}
    </TournamentPageState>
  ) : (
    content
  );
}

/** The podium the votes make; after the tournament the one it ended with, and how many people guessed it. */
function PodiumCard({
  predictions,
  standings,
  teams
}: Readonly<{
  predictions: TournamentPredictions;
  standings: readonly Standings[] | undefined;
  teams: Teams;
}>) {
  const t = useTranslations("tournamentDetail.predictions");
  const tPlace = useTranslations("kit.ui.place");
  const format = useFormatter();
  const { total } = predictions;
  const final = standings ? finalPodium(predictions, standings) : null;
  const steps = final ?? votedPodium(predictions);
  // The cached teams can lack a winner, whose votes count all the same: the standings carry the team too.
  const teamOf = (id: number) =>
    teams.get(id) ?? standings?.find((row) => row.team_id === id)?.team;
  const percent = (votes: number) => formatPercent(format, votes / total);

  return (
    <CardSurface
      title={t(final ? "finalPodium" : "podium")}
      subtitle={t("total", { count: total })}
      // Under the pinned rail, beside a list several screens long.
      className="lg:sticky lg:top-31"
      bodyClassName="@container"
    >
      <Podium
        crowned={final !== null}
        places={steps.map(({ place, teamIds, votes }) => {
          const standing = teamIds.flatMap((id) => teamOf(id) ?? []);
          const empty = teamIds.length === 0;
          return {
            key: place,
            href: null,
            name: teamIds.map((id) => teamOf(id)?.name ?? "—").join(", ") || "—",
            mark: (
              <>
                <span className="sr-only">{tPlace("place", { place })}</span>
                {standing.some((team) => team.image_url) ? (
                  <span className="mb-2.5 flex gap-2">
                    {standing.map((team) => (
                      <TeamLogo key={team.id} team={team} size="lg" />
                    ))}
                  </span>
                ) : null}
              </>
            ),
            count: Math.round((votes / total) * 100),
            shown: empty ? "" : percent(votes),
            unit: empty
              ? ""
              : final
                ? t("guessed", { count: votes, total })
                : t("votes", { count: votes })
          };
        })}
      />
      <div className="mt-4 grid gap-2 @md:grid-cols-[minmax(0,1fr)_minmax(0,1.14fr)_minmax(0,1fr)] @md:gap-x-2.5">
        {steps.map((step) => (
          <OtherTeams key={step.place} step={step} teams={teams} percent={percent} />
        ))}
      </div>
    </CardSurface>
  );
}

/** Who else is put on a place: a column under its step, a line of text where the card is too narrow for three. */
function OtherTeams({
  step: { place, rest },
  teams,
  percent
}: Readonly<{ step: PodiumStep; teams: Teams; percent: (votes: number) => string }>) {
  const t = useTranslations("tournamentDetail.predictions");
  const tPlace = useTranslations("kit.ui.place");
  // #2 stands on the left of #1. An empty column still holds its step's width.
  const column = place === 2 && "@md:order-first";
  if (rest.length === 0) return <span className={cn("hidden @md:block", column)} />;

  // "1 more team" takes the line the team itself would.
  const listed = rest.length > LISTED + 1 ? rest.slice(0, LISTED) : rest;
  const folded = rest.slice(listed.length);
  return (
    <div className={cn("flex items-baseline gap-2 text-caption", column)}>
      <span
        aria-hidden
        className={cn("aqt-tnum text-label font-bold @md:hidden", PLACE_COLOR[place - 1])}
      >
        {place}
      </span>
      <ul
        aria-label={t("otherVotes", { place: tPlace("place", { place }) })}
        className="flex min-w-0 flex-1 flex-wrap gap-x-3 gap-y-0.5 @md:grid @md:gap-1.5 @md:px-3"
      >
        {listed.map((row) => (
          <li key={row.team_id} className="flex min-w-0 justify-between gap-1.5 @md:gap-2.5">
            <TeamName
              team={teams.get(row.team_id)}
              size="xs"
              nameClassName="whitespace-normal hyphens-auto wrap-anywhere"
            />
            <span className="aqt-tnum shrink-0 text-[color:var(--aqt-fg-muted)]">
              {percent(row.count)}
            </span>
          </li>
        ))}
        {folded.length > 0 ? (
          <li className="aqt-tnum flex justify-between gap-1.5 text-[color:var(--aqt-fg-muted)] @md:gap-2.5">
            <span>{t("moreTeams", { count: folded.length })}</span>
            <span className="shrink-0">
              {percent(folded.reduce((sum, row) => sum + row.count, 0))}
            </span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

/** Somebody's podium in a line: short names keep to columns, a long one moves the next instead of breaking. */
function Picks({
  picks,
  teams,
  className
}: Readonly<{ picks: TournamentPredictionRow["picks"]; teams: Teams; className?: string }>) {
  const tPlace = useTranslations("kit.ui.place");
  return (
    <ol className={cn("flex flex-wrap gap-x-2 gap-y-0.5 text-caption", className)}>
      {picks.map(({ place, team_id, points }) => (
        <li key={place} className="flex min-w-[30%] max-w-full items-center gap-1.5">
          <span className="sr-only">{tPlace("place", { place })}</span>
          <span
            aria-hidden
            className={cn(
              "aqt-tnum text-label font-bold",
              points === 0 ? "text-[color:var(--aqt-fg-faint)]" : PLACE_COLOR[place - 1]
            )}
          >
            {place}
          </span>
          <TeamName
            team={teams.get(team_id)}
            size="xs"
            nameClassName={points === 0 ? "text-[color:var(--aqt-fg-dim)]" : undefined}
          />
          {points ? <PickPoints points={points} /> : null}
        </li>
      ))}
    </ol>
  );
}

function TournamentPeople({
  tournamentId,
  teams
}: Readonly<{ tournamentId: number; teams: Teams }>) {
  const t = useTranslations("tournamentDetail.predictions");
  const [page, setPage] = useState(1);
  const query = useQuery(predictionLeaderboardQueryOptions(tournamentId, page));

  return (
    <PeoplePages
      query={query}
      page={page}
      onPageChange={setPage}
      title={t("all")}
      loading={<TournamentPredictionListSkeleton />}
      empty={
        <TournamentPageState
          state="empty"
          title={t("empty.title")}
          description={t("empty.description")}
        />
      }
    >
      {(rows) => (
        <ol aria-label={t("table.label")} className="@container">
          {rows.map((row, index) => (
            <PersonRow key={index} row={row} medal className="first:border-t-0">
              <div
                className={cn("col-span-full grid gap-1", row.rank !== null && "@md:col-start-2")}
              >
                {row.picks.length > 0 ? <Picks picks={row.picks} teams={teams} /> : null}
                {row.second_picks?.length ? (
                  <>
                    <p className="mt-1.5 text-label text-[color:var(--aqt-fg-dim)] first:mt-0">
                      {t("second.pickTitle")}
                    </p>
                    <Picks picks={row.second_picks} teams={teams} />
                  </>
                ) : null}
              </div>
            </PersonRow>
          ))}
        </ol>
      )}
    </PeoplePages>
  );
}

function AllTimeTab({ workspaceId }: Readonly<{ workspaceId: number }>) {
  const t = useTranslations("tournamentDetail.predictions");
  const [page, setPage] = useState(1);
  const query = useQuery(workspacePredictionLeaderboardQueryOptions(workspaceId, page));

  return (
    <PeoplePages
      query={query}
      page={page}
      onPageChange={setPage}
      loading={<TournamentPredictionListSkeleton split />}
      empty={
        <TournamentPageState
          state="empty"
          title={t("allTimeEmpty.title")}
          description={t("allTimeEmpty.description")}
        />
      }
    >
      {(rows) => {
        const half = Math.ceil(rows.length / 2);
        return (
          <ol
            aria-label={t("table.allTimeLabel")}
            style={{ "--rows": half } as CSSProperties}
            className="lg:grid lg:auto-cols-fr lg:grid-flow-col lg:grid-rows-[repeat(var(--rows),auto)]"
          >
            {rows.map((row, index) => (
              <PersonRow
                key={index}
                row={row}
                className={cn(
                  "first:border-t-0",
                  index === half && "lg:border-t-0",
                  // On the left column, the longer of the two: the rule runs to the foot of the card.
                  index < half && rows.length > 1 && "lg:border-r"
                )}
              >
                <p className="col-start-2 col-end-[-1] text-caption text-[color:var(--aqt-fg-muted)]">
                  {t("record", { tournaments: row.tournaments, champions: row.champions })}
                </p>
              </PersonRow>
            ))}
          </ol>
        );
      }}
    </PeoplePages>
  );
}

/**
 * One person: their name, their place and points once there are any, and a line of `children` under it. The rank is
 * the server's: equal points share a place, so it is never the row's number. `medal` is for a finished tournament.
 */
function PersonRow({
  row: { rank, person, points },
  medal = false,
  className,
  children
}: Readonly<{
  row: Pick<TournamentPredictionRow, "rank" | "person" | "points">;
  medal?: boolean;
  className?: string;
  children: ReactNode;
}>) {
  const t = useTranslations("tournamentDetail.predictions");
  return (
    <li
      className={cn(
        "grid items-center gap-x-3 gap-y-1 border-t border-[color:var(--aqt-border)] px-4.5 py-2.5",
        rank === null ? "grid-cols-1" : "grid-cols-[1.375rem_minmax(0,1fr)_auto]",
        className
      )}
    >
      {rank === null ? null : medal && rank <= 3 ? (
        <PlaceBadge place={rank} />
      ) : (
        <span className="aqt-tnum text-center text-caption text-[color:var(--aqt-fg-faint)]">
          {rank}
        </span>
      )}
      <PlayerName display={person} className="text-body" />
      {points === null ? null : (
        <p className="text-label text-[color:var(--aqt-fg-muted)]">
          {t.rich("points", {
            count: points,
            n: (chunks) => (
              <b className="font-display text-heading font-bold tabular-nums text-[color:var(--aqt-fg)]">
                {chunks}
              </b>
            )
          })}
        </p>
      )}
      {children}
    </li>
  );
}

/** A page of people with its own loading, failure and emptiness; `children` draws the rows. */
function PeoplePages<R>({
  query,
  page,
  onPageChange,
  title,
  loading,
  empty,
  children
}: Readonly<{
  query: UseQueryResult<PaginatedResponse<R>>;
  page: number;
  onPageChange: (page: number) => void;
  title?: string;
  loading: ReactNode;
  empty: ReactNode;
  children: (rows: readonly R[]) => ReactNode;
}>) {
  if (!query.data) {
    return query.isError ? (
      <TournamentPageState state="initial-error" error={query.error} onRetry={() => void query.refetch()} />
    ) : (
      loading
    );
  }
  if (query.data.total === 0) return empty;

  const content = (
    <CardSurface title={title} flush>
      {children(query.data.results)}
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
