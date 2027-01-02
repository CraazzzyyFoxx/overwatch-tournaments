"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useTranslations } from "next-intl";

import TeamName from "@/components/TeamName";
import { tournamentOddsQueryOptions } from "@/lib/tournament/odds-query";
import { cn } from "@/lib/utils";
import type { Schema } from "@/types/api";
import type { Team } from "@/types/team.types";
import type { Tournament } from "@/types/tournament.types";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@craazzzyyfoxx/admin-kit/ui/table";

import { usePredictionTeams } from "../../_hooks/useTournamentPredictions";
import { OddsHistory, useChance } from "./OddsHistory";
import { OverviewSection } from "./OverviewCards";

/** How many teams are shown before "Show all". */
const SHOWN = 8;

type Row = Schema<"tournament.TeamOdds">;

/** Best first: by the title chance, which a finished tournament has none of, then by the place. */
const byStanding = (a: Row, b: Row) =>
  (b.title ?? 0) - (a.title ?? 0) ||
  (a.place_low ?? a.place ?? 0) - (b.place_low ?? b.place ?? 0) ||
  (a.place_high ?? 0) - (b.place_high ?? 0);

/**
 * Every team's chance to win the tournament: how it moved with the series, before the start and now, with the likely
 * place; once it is over, what it was before the start against the final place. One line while predictions are open or the playoff is unknown, nothing
 * for a tournament without odds.
 */
export function OddsCard({ tournament }: Readonly<{ tournament: Tournament }>) {
  const t = useTranslations("tournamentDetail.odds");
  const { data, isError } = useQuery(tournamentOddsQueryOptions(tournament.id));
  const rows = data?.teams ?? [];
  const { teams } = usePredictionTeams(
    tournament,
    rows.map((row) => row.team_id),
    rows.length > 0
  );

  // A failed read drops the numbers too: it may have been the one to say that predictions opened.
  if (!data || isError || data.state === "none") return null;
  if (data.state === "hidden" || data.state === "waiting") {
    return (
      <OverviewSection title={t("title")}>
        <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t(data.state)}</p>
      </OverviewSection>
    );
  }
  if (!teams) return null;
  const finished = data.state === "finished";
  const sorted = [...rows].sort(byStanding);
  // One point is no line.
  // An older tournament-service answers without them: during a rollback, and to a tab left open across one.
  const { steps = [], turning_point: turn = null } = data;
  const told = steps.length > 1;
  return (
    <OverviewSection title={t(finished && !told ? "finishedTitle" : "title")}>
      {told ? (
        <OddsHistory
          steps={steps}
          turn={turn}
          teamIds={sorted.map((row) => row.team_id)}
          teams={teams}
          finished={finished}
        />
      ) : null}
      <OddsTable
        rows={sorted}
        teams={teams}
        finished={finished}
        startLabel={t(finished && !told ? "finishedStart" : "start")}
      />
      {finished ? null : (
        <p className="mt-4 max-w-[70ch] text-label text-[color:var(--aqt-fg-dim)]">{t("note")}</p>
      )}
    </OverviewSection>
  );
}

function OddsTable({
  rows,
  teams,
  finished,
  startLabel
}: Readonly<{
  rows: readonly Row[];
  teams: ReadonlyMap<number, Team>;
  finished: boolean;
  startLabel: string;
}>) {
  const t = useTranslations("tournamentDetail.odds");
  const { chance } = useChance();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const hasStart = rows.some((row) => row.title_start !== null);

  const shown = (value: number | null) => (value === null ? "—" : chance(value));
  const head = "h-auto whitespace-normal px-0 py-2 align-bottom font-medium";
  const cell = "px-0 py-2";
  const number = cn(cell, "aqt-tnum text-right");
  const place = (
    <TableHead scope="col" className={cn(head, "w-14", !finished && "text-right sm:w-16")}>
      {t("place")}
    </TableHead>
  );
  const start = hasStart ? (
    <TableHead scope="col" className={cn(head, "text-right sm:w-28", finished ? "w-20" : "w-14")}>
      {startLabel}
    </TableHead>
  ) : null;

  return (
    <>
      <Table id={id} className="table-fixed">
        <TableHeader>
          <TableRow>
            {finished ? place : null}
            <TableHead scope="col" className={cn(head, "pr-3")}>
              {t("team")}
            </TableHead>
            {start}
            {finished ? null : (
              <>
                <TableHead scope="col" className={cn(head, "w-[5.25rem] text-right sm:w-28")}>
                  {t("now")}
                </TableHead>
                {place}
              </>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {(expanded ? rows : rows.slice(0, SHOWN)).map((row) => (
            <TableRow key={row.team_id}>
              {finished ? (
                <TableCell className={cn(cell, "aqt-tnum text-[color:var(--aqt-fg-dim)]")}>
                  {row.place}
                </TableCell>
              ) : null}
              <TableCell className={cn(cell, "pr-3")}>
                <TeamName
                  team={teams.get(row.team_id)}
                  size="xs"
                  className="flex"
                  nameClassName="font-medium"
                />
              </TableCell>
              {hasStart ? (
                <TableCell className={cn(number, "text-[color:var(--aqt-fg-muted)]")}>
                  {shown(row.title_start)}
                </TableCell>
              ) : null}
              {finished ? null : (
                <>
                  <TableCell
                    className={cn(
                      number,
                      row.place === null || row.place === 1
                        ? "font-semibold"
                        : "text-[color:var(--aqt-fg-dim)]"
                    )}
                  >
                    {row.place === null
                      ? shown(row.title)
                      : t(row.place === 1 ? "champion" : "out", { place: row.place })}
                  </TableCell>
                  <TableCell className={cn(number, "text-[color:var(--aqt-fg-muted)]")}>
                    {row.place_low === row.place_high
                      ? row.place_low
                      : `${row.place_low}–${row.place_high}`}
                  </TableCell>
                </>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {rows.length > SHOWN ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-3 w-full"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
          {expanded ? t("showLess") : t("showAll", { count: rows.length })}
        </Button>
      ) : null}
    </>
  );
}
