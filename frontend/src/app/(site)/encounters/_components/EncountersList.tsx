"use client";

import type { ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { MatchCard } from "@/app/(site)/tournaments/[slug]/_components/MatchCard";
import { MatchRow } from "@/app/(site)/tournaments/[slug]/_components/MatchRow";
import { CardColumns, SectionLink } from "@/app/(site)/tournaments/[slug]/_views/_components/OverviewCards";
import { balanceColumns } from "@/app/(site)/tournaments/[slug]/_views/tournamentInsights.model";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { TournamentTeamCardFrame } from "@/components/TournamentTeamCard";
import Image from "@/components/ui/image";
import { GameLabel } from "@/components/workspace/GameLabel";
import { GameMark } from "@/components/workspace/GameMark";
import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import { useTournamentPicture } from "@/hooks/useTournamentPicture";
import { UNKNOWN_ROUND_SHAPE } from "@/lib/bracket/round-name";
import { formatDateRange } from "@/lib/datetime";
import { useFormatter } from "@/lib/datetime/client";
import { isEncounterCompleted, isEncounterLive } from "@/lib/encounter/status";
import { formatPercent } from "@/lib/format";
import { groupDisplayName } from "@/lib/tournament/group";
import { tournamentHref } from "@/lib/tournament/url";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { DisciplineDescriptor } from "@/types/discipline.types";
import type { Encounter } from "@/types/encounter.types";
import type { Tournament } from "@/types/tournament.types";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";

import { groupEncounters, type EncounterRound } from "./encounters.groups";

type Games = Map<string, DisciplineDescriptor>;

/** A card's height in rows: its header is about one more, the gap under it a third. */
const roundWeight = (round: EncounterRound) => round.rows.length + 1.3;

/** "Playoffs · LB Round 2", "Group A · Round 3": the round with the stage or group it belongs to. */
function useRoundHeading() {
  const t = useTranslations();
  const roundLabel = useBracketRoundLabel();
  return (encounter: Encounter) => {
    const type = encounter.stage?.stage_type;
    const doubleElimination = type === "double_elimination";
    const elimination = doubleElimination || type === "single_elimination";
    const stage = elimination ? encounter.stage?.name : (encounter.stage_item?.name ?? encounter.stage?.name);
    const round = encounter.is_third_place
      ? t("bracket.thirdPlace")
      : encounter.is_final
        ? t(doubleElimination ? "bracket.grandFinal" : "bracket.final")
        : doubleElimination && encounter.round > 0
          ? t("bracket.upperRound", { n: String(encounter.round) })
          : roundLabel(encounter.round, UNKNOWN_ROUND_SHAPE);
    return stage ? `${groupDisplayName(stage, t("common.group"))} · ${round}` : round;
  };
}

/** When a match was played or is due. Imported history has no such moment: its tournament's dates say it. */
function useMoment() {
  const format = useFormatter();
  return (encounter: Encounter) => {
    const at = isEncounterCompleted(encounter) ? encounter.played_at : encounter.scheduled_at;
    if (at == null) return null;
    const date = new Date(at);
    return {
      // The month in full: engines disagree on the short Russian ones ("июл." and "июля"), which breaks hydration.
      day: format.dateTime(date, { day: "numeric", month: "long" }),
      time: format.dateTime(date, { hour: "2-digit", minute: "2-digit" })
    };
  };
}

/** This page as it stands, so the pre-game room can send the viewer back. */
function useReturnTo() {
  const pathname = usePathname();
  const search = useSearchParams()?.toString();
  return search ? `${pathname}?${search}` : pathname;
}

/** The list by date: each tournament under its picture, its rounds as the cards its own matches page draws. */
export function EncountersList({ rows, games }: Readonly<{ rows: Encounter[]; games?: Games }>) {
  return (
    <div className="space-y-8">
      {groupEncounters(rows).map(({ tournament, rounds }) => {
        const { left, right, tail } = balanceColumns(rounds, roundWeight);
        const card = (round: EncounterRound) => <RoundCard key={round.key} rows={round.rows} />;
        return (
          <section key={tournament.id} aria-label={tournament.name} className="space-y-3">
            <TournamentHead tournament={tournament} games={games} />
            {left.length === 0 || right.length === 0 ? (
              rounds.map(card)
            ) : (
              <>
                <CardColumns even main={left.map(card)} side={right.map(card)} />
                {tail ? card(tail) : null}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}

function TournamentHead({ tournament, games }: Readonly<{ tournament: Tournament; games?: Games }>) {
  const t = useTranslations();
  const format = useFormatter();
  const picture = useTournamentPicture(tournament);
  // One community's page, or its own host, need not name it over every tournament.
  const community = useWorkspaceStore((state) =>
    state.statsScope === "all" && state.hostLockedWorkspaceId === null
      ? state.workspaces.find((item) => item.id === tournament.workspace_id)?.name
      : undefined
  );
  const facts: { key: string; node: ReactNode }[] = [
    { key: "community", node: community },
    { key: "dates", node: formatDateRange(format, tournament.start_date, tournament.end_date) },
    { key: "game", node: games ? <GameLabel code={tournament.discipline} games={games} /> : null }
  ].filter((fact) => fact.node);

  return (
    <header className="flex items-center gap-3 sm:gap-4">
      {/* `null` is a tournament with nothing to show; `undefined` keeps the frame while its picture is looked up. */}
      {picture === null ? null : (
        <span className="relative aspect-video w-21 shrink-0 overflow-hidden rounded-lg border border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] sm:w-28">
          {picture ? <Image src={picture} alt="" fill sizes="7rem" className="object-cover" /> : null}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <h2 className="line-clamp-2 font-display text-heading font-semibold wrap-anywhere sm:text-title">
          <HoverPrefetchLink
            href={tournamentHref(tournament)}
            className="rounded-sm transition-colors hover:text-[color:var(--aqt-teal)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[color:var(--aqt-teal)]"
          >
            {tournament.name}
          </HoverPrefetchLink>
        </h2>
        <p className="aqt-tnum mt-0.5 flex flex-wrap items-center gap-x-1.5 text-caption text-[color:var(--aqt-fg-muted)]">
          {facts.map((fact, index) => (
            <span key={fact.key} className="inline-flex min-w-0 items-center gap-x-1.5">
              {fact.node}
              {index < facts.length - 1 ? (
                <span aria-hidden className="text-[color:var(--aqt-fg-dim)]">
                  ·
                </span>
              ) : null}
            </span>
          ))}
        </p>
      </div>
      <span className="max-sm:hidden">
        <SectionLink href={tournamentHref(tournament, "/bracket")}>{t("common.bracket")}</SectionLink>
      </span>
    </header>
  );
}

/** One round: what all its matches share (the day, the format) in the header, once. */
function RoundCard({ rows }: Readonly<{ rows: Encounter[] }>) {
  const heading = useRoundHeading();
  const moment = useMoment();
  const t = useTranslations();
  const returnTo = useReturnTo();
  const moments = rows.map(moment);
  const days = new Set(moments.flatMap((at) => at?.day ?? []));
  const formats = new Set(rows.map((row) => row.best_of));
  const bestOf = (count: number) => t("encounters.bestOfShort", { count });
  const meta = [days.size === 1 ? [...days][0] : null, formats.size === 1 ? bestOf(rows[0].best_of) : null].filter(
    Boolean
  );

  return (
    <TournamentTeamCardFrame name={heading(rows[0])} metricValue={meta.length ? meta.join(" · ") : undefined}>
      {rows.map((row, index) => (
        <MatchRow
          key={row.id}
          encounter={row}
          leading={isEncounterLive(row) ? <LiveMark /> : days.size > 1 ? moments[index]?.day : moments[index]?.time}
          trailing={formats.size > 1 ? bestOf(row.best_of) : undefined}
          returnTo={returnTo}
        />
      ))}
    </TournamentTeamCardFrame>
  );
}

function LiveMark() {
  const t = useTranslations();
  return (
    <span className="inline-flex items-center gap-1.5 font-semibold text-[color:var(--aqt-status-live)]">
      <StatusDot pulse />
      {t("encounters.state.live")}
    </span>
  );
}

/** Matches in order of closeness: neighbours share no tournament, so each names its own beside the score. */
export function ClosestEncounters({ rows, games }: Readonly<{ rows: Encounter[]; games?: Games }>) {
  const format = useFormatter();
  const heading = useRoundHeading();
  const moment = useMoment();
  const returnTo = useReturnTo();
  return (
    <Card className="overflow-hidden">
      {rows.map((row) => {
        const game = games?.get(row.discipline);
        const closeness =
          row.closeness == null ? null : (
            <span className="aqt-tnum text-caption font-semibold text-[color:var(--aqt-fg)]">
              {formatPercent(format, row.closeness)}
            </span>
          );
        return (
          <MatchRow
            key={row.id}
            encounter={row}
            leading={closeness}
            context={
              <>
                <span className="flex min-w-0 items-center gap-1.5 lg:justify-end">
                  {/* A phone hides the leading cell. */}
                  {closeness ? <span className="sm:hidden">{closeness}</span> : null}
                  {game ? <GameMark discipline={game} size={14} /> : games ? <span>{row.discipline}</span> : null}
                  <span className="truncate" title={row.tournament?.name}>
                    {row.tournament?.name}
                  </span>
                </span>
                <span className="block truncate text-label text-[color:var(--aqt-fg-dim)]">
                  {[heading(row), moment(row)?.day].filter(Boolean).join(" · ")}
                </span>
              </>
            }
            returnTo={returnTo}
          />
        );
      })}
    </Card>
  );
}

/** What is being played right now, over the list. */
export function LiveEncounters({ rows }: Readonly<{ rows: Encounter[] }>) {
  const t = useTranslations();
  const heading = useRoundHeading();
  return (
    <section aria-label={t("common.now")} className="space-y-3">
      <h2 className="font-display text-title font-semibold">{t("common.now")}</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {rows.map((row) => (
          <MatchCard
            key={row.id}
            encounter={row}
            eyebrow={[row.tournament?.name, heading(row), t("encounters.bestOfShort", { count: row.best_of })]
              .filter(Boolean)
              .join(" · ")}
            href={`/encounters/${row.id}`}
          />
        ))}
      </div>
    </section>
  );
}

/** The list's shape: a tournament's head over two columns of round cards. */
export function EncountersListSkeleton() {
  return (
    <div aria-hidden className="space-y-3">
      <div className="flex items-center gap-3 sm:gap-4">
        <Skeleton className="aspect-video w-21 rounded-lg sm:w-28" />
        <div className="space-y-2">
          <Skeleton className="h-6 w-52" />
          <Skeleton className="h-4 w-36" />
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-64 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
