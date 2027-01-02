import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Info, Lock, Trophy } from "lucide-react";

import type { EncounterSummary } from "@/types/encounter.types";
import { Stage, Standings } from "@/types/tournament.types";
import { cn } from "@/lib/utils";
import { sortStandingsMatches } from "@/lib/tournament/match-order";
import { groupDisplayName } from "@/lib/tournament/group";
import { straddlingTieGroups } from "@/lib/tournament/tie-clusters";
import type { StandingsCuts } from "@/lib/flow/standingsCuts";
import { useTranslations } from "next-intl";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { formatBuchholz } from "@/lib/tournament/tiebreakers";
import { useTiebreakerLabel } from "@/lib/tournament/useTiebreakerLabel";
import tournamentService from "@/services/tournament.service";
import TeamName from "@/components/TeamName";
import { ResTag, type ResTagKind } from "@/components/match/cells";
import { Badge } from "@/components/ui/badge";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";

interface StandingTableProps {
  standings: Standings[];
  is_groups: boolean;
  stages?: Stage[];
  // Groups: the places the filters after the stage cut this group at (`standingsCuts`).
  cuts?: StandingsCuts;
  // Playoff/overall: mark rank 1 as the crowned winner.
  crownTop?: boolean;
}

export function getStandingsStagesQueryOptions(
  tournamentId: number | undefined,
  providedStages: Stage[] | undefined,
  getStages: (id: number) => Promise<Stage[]> = (id) => tournamentService.getStages(id)
) {
  return {
    queryKey: tournamentQueryKeys.stages(tournamentId ?? 0),
    queryFn: () => (tournamentId == null ? Promise.resolve([]) : getStages(tournamentId)),
    enabled: tournamentId != null && providedStages === undefined
  };
}

/** The row's place against the lines: the crowned winner, a tie a line cuts, the advancing block. */
type Zone = "crown" | "tie" | "advance";

export const ROW_TINT: Record<Zone, string> = {
  crown:
    "bg-[color:color-mix(in_srgb,var(--aqt-medal-gold)_6%,transparent)] hover:bg-[color:color-mix(in_srgb,var(--aqt-medal-gold)_10%,transparent)]",
  tie: "bg-[color:color-mix(in_srgb,var(--aqt-amber)_8%,transparent)] hover:bg-[color:color-mix(in_srgb,var(--aqt-amber)_13%,transparent)]",
  advance:
    "bg-[color:color-mix(in_srgb,var(--aqt-teal)_5%,transparent)] hover:bg-[color:color-mix(in_srgb,var(--aqt-teal)_9%,transparent)]"
};

const RANK_TONE: Record<Zone, string> = {
  crown: "text-[color:var(--aqt-medal-gold)]",
  tie: "text-[color:var(--aqt-amber)]",
  advance: "text-[color:var(--aqt-teal)]"
};

const NO_CUTS: StandingsCuts = { advance: [], upper: [] };

export const CELL = "px-2.5 py-2.75";
export const HEAD = "h-auto px-2.5 py-2.5 whitespace-nowrap";

/**
 * The team column stays put while the row scrolls under it. Opaque, so the
 * cells sliding beneath never show through, and ruled on its right edge by a
 * pseudo-element: a collapsed table's own border would not travel with it.
 */
const STICKY_TEAM =
  "sticky left-0 z-2 bg-[color:var(--aqt-card)] after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-[color:var(--aqt-border)]";

/** A dashed rule across the table, its `data-label` centred on it. */
export const CUT_LINE =
  "relative h-0 before:absolute before:inset-x-3.5 before:top-1/2 before:border-t-[1.5px] before:border-dashed before:border-[color:color-mix(in_srgb,var(--aqt-teal)_40%,transparent)] after:absolute after:left-1/2 after:top-1/2 after:-translate-x-1/2 after:-translate-y-1/2 after:whitespace-nowrap after:bg-[color:var(--aqt-card)] after:px-2.5 after:py-0.5 after:font-[family-name:var(--aqt-data)] text-label font-bold uppercase tracking-label after:text-[color:var(--aqt-teal)] after:content-[attr(data-label)]";

/** The team's own seat and what the other seats scored, from the encounter's participations. */
function seatScores(teamId: number, encounter: EncounterSummary): { own: number; others: number[] } {
  const seats = encounter.teams ?? [];
  return {
    own: seats.find((seat) => seat.team_id === teamId)?.score ?? 0,
    others: seats.filter((seat) => seat.team_id !== teamId).map((seat) => seat.score)
  };
}

function resultOf(teamId: number, encounter: EncounterSummary): ResTagKind {
  const { own, others } = seatScores(teamId, encounter);
  const best = Math.max(...others, 0);
  if (own === best) return "d";
  return own > best ? "w" : "l";
}

function computeMaps(teamId: number, history: EncounterSummary[]) {
  let won = 0;
  let lost = 0;
  for (const encounter of history) {
    const { own, others } = seatScores(teamId, encounter);
    won += own;
    lost += others.reduce((sum, score) => sum + score, 0);
  }
  return { won, lost, diff: won - lost };
}

export function MapDiff({ diff }: Readonly<{ diff: number }>) {
  const tone =
    diff > 0
      ? "text-[color:var(--aqt-emerald)]"
      : diff < 0
        ? "text-[color:var(--aqt-rose)]"
        : "text-[color:var(--aqt-fg-dim)]";
  const text = diff > 0 ? `+${diff}` : diff < 0 ? `−${Math.abs(diff)}` : "0";
  return (
    <span data-diff className={cn("aqt-tnum text-caption font-bold", tone)}>
      {text}
    </span>
  );
}

function FormChips({ results }: Readonly<{ results: ResTagKind[] }>) {
  if (results.length === 0) {
    return <span className="text-[color:var(--aqt-fg-faint)]">—</span>;
  }
  return (
    <span data-form className="inline-flex gap-0.75">
      {results.slice(-5).map((result, index) => (
        <ResTag key={index} kind={result} />
      ))}
    </span>
  );
}

function TeamCell({ standing, showGroup }: Readonly<{ standing: Standings; showGroup: boolean }>) {
  const t = useTranslations();
  const groupName = standing.team?.group?.name;
  // A team a Swiss threshold eliminated keeps its place in the table, read as done.
  const eliminated = standing.swiss_status === "eliminated";
  const byes = showGroup ? [] : (standing.bye_rounds ?? []);
  return (
    // Capped on a phone: the name truncates instead of pushing the result columns past the edge.
    <div className="flex min-w-32.5 items-center gap-3 max-sm:max-w-36 max-sm:flex-col max-sm:items-start max-sm:gap-1">
      <div className="flex flex-col gap-0.5 max-sm:max-w-full">
        <TeamName
          team={standing.team}
          size="xs"
          nameClassName={cn(
            "font-display text-body leading-tight font-bold",
            eliminated ? "text-[color:var(--aqt-fg-dim)]" : "text-[color:var(--aqt-fg)]"
          )}
        />
        {showGroup && groupName && (
          <span className="aqt-tnum text-label leading-tight text-[color:var(--aqt-fg-dim)]">
            {groupDisplayName(groupName, t("common.group"))}
          </span>
        )}
        {byes.length > 0 && (
          <span data-bye className="aqt-tnum text-label leading-tight text-[color:var(--aqt-fg-dim)]">
            {t("standings.byeRounds", { count: byes.length, rounds: byes.join(", ") })}
          </span>
        )}
      </div>
      {/* A Swiss threshold's verdict, the server's: final, unlike the cut-line. */}
      {standing.swiss_status === "qualified" ? (
        <Badge data-status voice="label" tone="accent">
          {t("standings.swissQualified")}
        </Badge>
      ) : eliminated ? (
        <Badge data-status voice="label" tone="neutral">
          {t("standings.swissEliminated")}
        </Badge>
      ) : null}
    </div>
  );
}

function ProgressBreakdown({ rounds, total }: { rounds: Standings["progressive_rounds"]; total: number }) {
  const t = useTranslations();
  return (
    <>
      <p className="mb-3 text-caption text-[color:var(--aqt-fg-muted)]">
        {t("standings.progressiveFormula")}
      </p>
      <dl className="space-y-1 text-sm tabular-nums">
        {/* Object.entries enumerates integer round keys numerically, not lexicographically. */}
        {Object.entries(rounds ?? {}).map(([round, points]) => (
          <div key={round} className="flex justify-between gap-4">
            <dt>{t("standings.progressiveRound", { round })}</dt>
            <dd>{points}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 border-t border-[color:var(--aqt-border)] pt-1 font-semibold">
          <dt>{t("standings.progressiveTotal")}</dt>
          <dd>{total}</dd>
        </div>
      </dl>
    </>
  );
}

function ProgressScore({ standing }: { standing: Standings }) {
  const t = useTranslations();
  const total = standing.tb_metrics?.progressive_score;
  if (total == null) return "—";

  const label = `${standing.team?.name ?? t("common.tbd")} · ${t("standings.progressiveBreakdown")}`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="inline"
          aria-label={`${label}: ${total}`}
          className="-my-1.5 min-h-8 min-w-8 justify-end gap-1 tabular-nums hover:bg-transparent hover:text-[color:var(--aqt-teal)]"
        >
          {total}
          <Info aria-hidden className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={label}
        className="max-h-[min(60dvh,var(--radix-popover-content-available-height))] w-[min(17rem,calc(100vw-2rem))] overflow-y-auto p-3"
      >
        <ProgressBreakdown rounds={standing.progressive_rounds} total={total} />
      </PopoverContent>
    </Popover>
  );
}

const StandingsTable = ({
  standings,
  is_groups,
  stages: providedStages,
  cuts = NO_CUTS,
  crownTop = false
}: StandingTableProps) => {
  const t = useTranslations();

  const tournamentId = standings[0]?.tournament_id;
  const stagesQuery = useQuery(getStandingsStagesQueryOptions(tournamentId, providedStages));
  const stages = providedStages ?? stagesQuery.data ?? [];

  const stage = stages.find((candidate) => candidate.id === standings[0]?.stage_id) ?? standings[0]?.stage;
  const showProgress =
    is_groups && stage?.stage_type === "swiss" && standings[0]?.tiebreak_order?.includes("progressive_score");
  const sortedStandings = [...standings].sort((a, b) => {
    const left = is_groups ? a.position : a.overall_position;
    const right = is_groups ? b.position : b.overall_position;
    return left - right;
  });

  // A cut at or past the last row has nothing below it to separate.
  const advanceCuts = is_groups ? cuts.advance.filter((cut) => cut < sortedStandings.length) : [];
  // A split that lands on an advance line would draw two rules in one place: the advance line says more.
  const upperCuts = is_groups
    ? cuts.upper.filter((cut) => cut < sortedStandings.length && !advanceCuts.includes(cut))
    : [];
  const advanceCount = is_groups && cuts.advance.length > 0 ? Math.max(...cuts.advance) : 0;
  // Which clusters a line cuts. A cluster split by both reports the advance line: being out beats starting a bracket down.
  const tiedAt = (lines: number[]) =>
    new Set(lines.flatMap((cut) => [...straddlingTieGroups(sortedStandings, cut)]));
  const tiedAtCut = tiedAt(advanceCuts);
  const tiedAtUpperCut = tiedAt(upperCuts);
  const columnCount = showProgress ? 9 : is_groups ? 8 : 6;

  const tieClusterTitle = t("standings.tieCluster");
  const pinnedTitle = t("standings.pinnedPlace");

  const labelFor = useTiebreakerLabel(stage?.scoring.columns ?? []);

  return (
    <div>
      <section
        className="relative w-full min-w-0 max-w-full overflow-x-auto overflow-y-clip overscroll-x-contain [scrollbar-width:none] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)] [&::-webkit-scrollbar]:hidden"
        aria-label={t("tournamentDetail.publicPages.standings.tableLabel")}
        tabIndex={0}
      >
        {/* A phone's minimum is the column widths plus the capped team, so #, team and the result fit 356px. */}
        <Table
          wrapperClassName="overflow-visible"
          className={
            showProgress
              ? "min-w-208 max-sm:min-w-190"
              : is_groups
                ? "min-w-184 max-sm:min-w-166"
                : "min-w-184 max-sm:min-w-172.5"
          }
        >
          <TableHeader>
            {is_groups ? (
              <TableRow>
                {/* Wide enough for a two-digit rank plus the tie `=` marker,
                    which otherwise wraps under the number. */}
                <TableHead scope="col" className={HEAD} style={{ width: 52 }}>
                  #
                </TableHead>
                <TableHead scope="col" className={cn(HEAD, STICKY_TEAM, "z-3")}>
                  {t("standings.colTeam")}
                </TableHead>
                <TableHead scope="col" className={cn(HEAD, "text-right")} style={{ width: 48 }}>
                  {t("standings.colPts")}
                </TableHead>
                <TableHead scope="col" className={cn(HEAD, "text-center")} style={{ width: 70 }}>
                  {t("standings.colWDL")}
                </TableHead>
                <TableHead
                  scope="col"
                  className={cn(HEAD, "text-right")}
                  style={{ width: 48 }}
                  title={t("common.headToHead")}
                >
                  {t("standings.colH2H")}
                </TableHead>
                {/* Two numbers, and `13.0 · 17.5` is the widest they get: the
                    column is sized for that so the pair never breaks onto a
                    second line and doubles the row's height. */}
                <TableHead
                  scope="col"
                  className={cn(HEAD, "text-right")}
                  style={{ width: 116 }}
                  title={t("standings.buchholzMedianFull")}
                >
                  {t("common.buchholz")}
                </TableHead>
                {showProgress && (
                  <TableHead
                    scope="col"
                    className={cn(HEAD, "text-right")}
                    style={{ width: 96 }}
                    title={t("standings.progressiveFormula")}
                  >
                    {t("standings.progressiveScore")}
                  </TableHead>
                )}
                <TableHead
                  scope="col"
                  className={cn(HEAD, "text-right")}
                  style={{ width: 54 }}
                  title={t("common.scoreDiff")}
                >
                  +/−
                </TableHead>
                <TableHead scope="col" className={cn(HEAD, "text-center")} style={{ width: 110 }}>
                  {t("standings.colForm")}
                </TableHead>
              </TableRow>
            ) : (
              <TableRow>
                <TableHead scope="col" className={HEAD} style={{ width: 56 }}>
                  #
                </TableHead>
                <TableHead scope="col" className={cn(HEAD, STICKY_TEAM, "z-3")}>
                  {t("standings.colTeam")}
                </TableHead>
                <TableHead scope="col" className={cn(HEAD, "text-center")} style={{ width: 90 }}>
                  {t("standings.colRecord")}
                </TableHead>
                <TableHead scope="col" className={cn(HEAD, "text-right")} style={{ width: 170 }}>
                  {t("standings.colMaps")}
                </TableHead>
                <TableHead scope="col" className={cn(HEAD, "text-right")} style={{ width: 80 }}>
                  {t("standings.colMapDiff")}
                </TableHead>
                <TableHead scope="col" className={cn(HEAD, "text-center")} style={{ width: 130 }}>
                  {t("standings.colForm")}
                </TableHead>
              </TableRow>
            )}
          </TableHeader>
          <TableBody>
            {sortedStandings.map((standing, index) => {
              const position = is_groups ? standing.position : standing.overall_position;
              const tieHead = is_groups ? standing.tie_group : null;
              const history = sortStandingsMatches(standing.matches_history ?? []);
              const results = history.map((encounter) => resultOf(standing.team_id, encounter));
              const maps = computeMaps(standing.team_id, history);
              const total = maps.won + maps.lost;
              const wPct = total > 0 ? (maps.won / total) * 100 : 0;
              const advancing = position <= advanceCount;
              const crowned = !is_groups && crownTop && position === 1;
              // A tie a line cuts through is the row's real status: which side it lands on is not settled by results.
              const tieVerdict =
                tieHead == null
                  ? null
                  : tiedAtCut.has(tieHead)
                    ? ("advance" as const)
                    : tiedAtUpperCut.has(tieHead)
                      ? ("upper" as const)
                      : null;
              const zone: Zone | null = crowned ? "crown" : tieVerdict ? "tie" : advancing ? "advance" : null;

              return (
                <React.Fragment
                  key={`${standing.stage_item_id ?? standing.stage_id ?? "s"}-${standing.team_id}`}
                >
                  <TableRow
                    data-advance={advancing || undefined}
                    data-tie={tieVerdict ?? undefined}
                    className={zone ? ROW_TINT[zone] : undefined}
                  >
                    <TableCell className={cn(CELL, "whitespace-nowrap")}>
                      {crowned && (
                        <Trophy
                          aria-hidden
                          className="mr-1.5 inline size-3.5 align-[-0.125em] text-[color:var(--aqt-medal-gold)]"
                        />
                      )}
                      {/* Every row of a cluster shows its head's position, so
                          4/4/6 reads as "these two were never separated". The
                          next distinct row keeps the position it earned.
                          `tie_group` is a GROUP-relative position, so it means
                          nothing in the overall table, which ranks by
                          `overall_position`. */}
                      <span
                        data-rank
                        className={cn(
                          "inline-block min-w-6 font-display text-title leading-none font-extrabold tabular-nums",
                          standing.swiss_status === "eliminated"
                            ? "text-[color:var(--aqt-fg-dim)]"
                            : zone
                              ? RANK_TONE[zone]
                              : "text-[color:var(--aqt-fg-faint)]"
                        )}
                        title={
                          tieVerdict === "advance"
                            ? t("standings.tieDecidesAdvance")
                            : tieVerdict === "upper"
                              ? t("standings.tieDecidesUpper")
                              : tieHead != null
                                ? tieClusterTitle
                                : undefined
                        }
                      >
                        {tieHead ?? position}
                      </span>
                      {tieHead != null && (
                        <span
                          className="ml-0.5 text-[color:var(--aqt-fg-dim)]"
                          title={tieClusterTitle}
                          aria-label={tieClusterTitle}
                        >
                          =
                        </span>
                      )}
                      {standing.is_pinned && (
                        <span
                          className="ml-1 inline-flex align-[-0.125em] text-[color:var(--aqt-fg-dim)]"
                          title={pinnedTitle}
                        >
                          <Lock aria-hidden className="size-3" />
                          <span className="sr-only">{pinnedTitle}</span>
                        </span>
                      )}
                    </TableCell>
                    <TableCell className={cn(CELL, STICKY_TEAM)}>
                      <TeamCell standing={standing} showGroup={!is_groups} />
                    </TableCell>
                    {is_groups && (
                      <TableCell
                        className={cn(CELL, "text-right tabular-nums text-[color:var(--aqt-fg-muted)]")}
                      >
                        {standing.points.toFixed(1)}
                      </TableCell>
                    )}
                    <TableCell className={cn(CELL, "text-center")}>
                      <span className="aqt-tnum inline-flex items-baseline gap-1 text-body font-semibold">
                        <span className="text-[color:var(--aqt-emerald)]">{standing.win}</span>
                        <span className="text-[color:var(--aqt-fg-dim)]">·</span>
                        <span className="text-[color:var(--aqt-amber)]">{standing.draw}</span>
                        <span className="text-[color:var(--aqt-fg-dim)]">·</span>
                        <span className="text-[color:var(--aqt-fg-dim)]">{standing.lose}</span>
                      </span>
                    </TableCell>

                    {is_groups ? (
                      <>
                        <TableCell
                          className={cn(CELL, "text-right tabular-nums text-[color:var(--aqt-fg-dim)]")}
                        >
                          {standing.tb ? standing.tb : "—"}
                        </TableCell>
                        <TableCell
                          className={cn(
                            CELL,
                            "whitespace-nowrap text-right tabular-nums text-[color:var(--aqt-fg-dim)]"
                          )}
                        >
                          {standing.buchholz == null ? (
                            "—"
                          ) : (
                            <>
                              {formatBuchholz(standing.buchholz)}
                              {/* Two teams level on the median but split by the
                                  full value can now be read off the table. */}
                              {standing.full_buchholz != null && (
                                <span className="opacity-55">
                                  {" · "}
                                  {formatBuchholz(standing.full_buchholz)}
                                </span>
                              )}
                            </>
                          )}
                        </TableCell>
                        {showProgress && (
                          <TableCell className={cn(CELL, "text-right")}>
                            <ProgressScore standing={standing} />
                          </TableCell>
                        )}
                        <TableCell className={cn(CELL, "text-right")}>
                          <MapDiff diff={standing.score_differential ?? maps.diff} />
                        </TableCell>
                        <TableCell className={cn(CELL, "text-center")}>
                          <FormChips results={results} />
                        </TableCell>
                      </>
                    ) : (
                      <>
                        <TableCell className={cn(CELL, "text-right")}>
                          <span className="flex items-center justify-end gap-2.25">
                            <span className="aqt-tnum min-w-12.5 text-right text-caption font-semibold text-[color:var(--aqt-fg-muted)]">
                              {maps.won}–{maps.lost}
                            </span>
                            {/* The map split: won emerald, lost rose. */}
                            <span className="flex h-1.5 w-22.5 overflow-hidden rounded-full bg-[color:var(--aqt-overlay-2)]">
                              <span
                                className="h-full bg-[color:var(--aqt-emerald)]"
                                style={{ width: `${wPct}%` }}
                              />
                              <span
                                className="h-full bg-[color:color-mix(in_srgb,var(--aqt-rose)_40%,transparent)]"
                                style={{ width: `${100 - wPct}%` }}
                              />
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className={cn(CELL, "text-right")}>
                          <MapDiff diff={maps.diff} />
                        </TableCell>
                        <TableCell className={cn(CELL, "text-center")}>
                          <FormChips results={results} />
                        </TableCell>
                      </>
                    )}
                  </TableRow>

                  {upperCuts.includes(index + 1) && (
                    <TableRow>
                      <TableCell
                        colSpan={columnCount}
                        className={cn(CELL, CUT_LINE)}
                        data-cut="upper"
                        data-label={t("standings.upperBracketCut", { count: index + 1 })}
                      />
                    </TableRow>
                  )}

                  {advanceCuts.includes(index + 1) && (
                    <TableRow>
                      <TableCell
                        colSpan={columnCount}
                        className={cn(CELL, CUT_LINE)}
                        data-cut="advance"
                        data-label={t("common.topAdvance", { count: index + 1 })}
                      />
                    </TableRow>
                  )}
                </React.Fragment>
              );
            })}
          </TableBody>
        </Table>
      </section>
      {is_groups &&
      sortedStandings[0]?.tiebreak_order &&
      sortedStandings[0].tiebreak_order.length > 0 ? (
        <div className="flex items-center gap-3 border-t border-[color:var(--aqt-border)] px-4.5 py-3 text-label max-sm:flex-col max-sm:items-start max-sm:gap-2">
          <Eyebrow className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Info aria-hidden className="size-3.25" />
            <span>{t("common.tiebreakers")}</span>
          </Eyebrow>
          <div className="flex flex-wrap items-center gap-1.5">
            {sortedStandings[0].tiebreak_order.map((metricId, idx) => {
              const label = labelFor(metricId);
              return (
                <React.Fragment key={metricId}>
                  {/* Ordering separator beside real text, so it takes the same
                      aria-hidden treatment as the sanctioned "View all →". The
                      rank each metric holds is already in its title. */}
                  {idx > 0 && (
                    <span className="text-[color:var(--aqt-fg-faint)]" aria-hidden>
                      →
                    </span>
                  )}
                  <span
                    className="font-medium text-[color:var(--aqt-fg-dim)]"
                    title={t("standings.priority", { n: String(idx + 1) })}
                  >
                    {label}
                  </span>
                </React.Fragment>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default StandingsTable;
