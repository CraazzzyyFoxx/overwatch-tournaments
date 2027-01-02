"use client";

import { useId } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { useFormatter } from "@/lib/datetime/client";
import type { Schema } from "@/types/api";
import type { Team } from "@/types/team.types";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import type { OddsPoint } from "./OddsChart";

const OddsChart = dynamic(() => import("./OddsChart"), {
  ssr: false,
  loading: () => <Skeleton className="h-50 w-full rounded-lg" />
});

/** Told apart on the dark card; as many teams are drawn. */
const COLORS = [
  "var(--aqt-teal)",
  "var(--aqt-amber)",
  "var(--aqt-rose)",
  "var(--aqt-blue)",
  "var(--aqt-violet)"
];

function pointsOf(steps: readonly Schema<"tournament.OddsStep">[]): OddsPoint[] {
  let series = 0;
  return steps.map((step, index) => {
    series += step.encounter_ids.length;
    const changed = index > 0 && step.encounter_ids.length === 0;
    return { series, x: changed ? series + 0.5 : series, title: step.title };
  });
}

/** A chance in whole percents. 1000 simulations never prove one to be 0 or 1: only a certain place does. */
export function useChance() {
  const format = useFormatter();
  const percent = (value: number) =>
    format.number(value, { style: "percent", maximumFractionDigits: 0 });
  const chance = (value: number) => {
    if (value < 0.01) return `<${percent(0.01)}`;
    return value > 0.99 ? `>${percent(0.99)}` : percent(value);
  };
  return { percent, chance };
}

/**
 * How the title chances moved with every series: a line for each of the teams that came closest to the title, what the
 * others reached at most, and the series that turned the tournament.
 */
export function OddsHistory({
  steps,
  turn,
  teamIds,
  teams,
  finished
}: Readonly<{
  steps: readonly Schema<"tournament.OddsStep">[];
  turn: Schema<"tournament.OddsTurningPoint"> | null;
  /** Every team, best first: it orders equal peaks. */
  teamIds: readonly number[];
  teams: ReadonlyMap<number, Team>;
  finished: boolean;
}>) {
  const t = useTranslations("tournamentDetail.odds");
  const { percent, chance } = useChance();
  const captionId = useId();

  const points = pointsOf(steps);
  const end = points[points.length - 1];
  // The end of a finished tournament is its result, not a forecast.
  const at = (value: number, point: OddsPoint) =>
    finished && point === end ? percent(value) : chance(value);

  const peakOf = (teamId: number) => Math.max(...points.map((point) => point.title[teamId] ?? 0));
  const byPeak = teamIds
    .map((teamId) => ({ teamId, peak: peakOf(teamId) }))
    .sort((a, b) => b.peak - a.peak);
  const lines = byPeak.slice(0, COLORS.length).map(({ teamId, peak }, index) => {
    const own = points.filter((point) => teamId in point.title);
    return {
      teamId,
      name: teams.get(teamId)?.name ?? "—",
      color: COLORS[index],
      summary: own.length
        ? t(finished ? "lineFinished" : "line", {
            first: at(own[0].title[teamId], own[0]),
            peak: at(peak, own.find((point) => point.title[teamId] === peak) ?? own[0]),
            last: at(own[own.length - 1].title[teamId], own[own.length - 1])
          })
        : null
    };
  });
  const others = byPeak.slice(COLORS.length);
  // Rounded up, or "never above" could be untrue. The chances are thousandths.
  const ceiling = Math.max(1, Math.ceil(Math.round((others[0]?.peak ?? 0) * 1000) / 10)) / 100;

  const winner = turn && teams.get(turn.team_id)?.name;
  const loser = turn && teams.get(turn.opponent_id)?.name;
  const turned =
    turn && points[steps.findIndex((step) => step.encounter_ids.includes(turn.encounter_id))];

  return (
    <figure aria-labelledby={captionId} className="mb-5 min-w-0">
      <figcaption id={captionId} className="mb-2 text-caption text-[color:var(--aqt-fg-muted)]">
        {t("history")}
      </figcaption>
      <OddsChart label={t("history")} lines={lines} points={points} percent={percent} chance={at} />
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-caption">
        {lines.map((line) => (
          <li key={line.teamId} className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-xs"
              style={{ backgroundColor: line.color }}
            />
            <span className="truncate">{line.name}</span>
            {line.summary ? <span className="sr-only">{line.summary}</span> : null}
          </li>
        ))}
      </ul>
      {others.length > 0 ? (
        <p className="mt-2 text-caption text-[color:var(--aqt-fg-muted)]">
          {t("others", { count: others.length, peak: percent(ceiling) })}
        </p>
      ) : null}
      {turn && turned && winner && loser ? (
        <p className="mt-3 max-w-[70ch] text-sm">
          {t.rich("turn", {
            winner,
            loser,
            score: `${turn.team_score}:${turn.opponent_score}`,
            before: chance(turn.before),
            after: at(turn.after, turned),
            link: (chunks) => (
              <Link
                href={`/encounters/${turn.encounter_id}`}
                className="font-medium text-[color:var(--aqt-teal)] underline underline-offset-2"
              >
                {chunks}
              </Link>
            )
          })}
        </p>
      ) : null}
    </figure>
  );
}
