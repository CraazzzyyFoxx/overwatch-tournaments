"use client";

import { useTranslations } from "next-intl";

import TeamName from "@/components/TeamName";
import { Badge } from "@/components/ui/badge";
import { Eyebrow, eyebrowClass } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@craazzzyyfoxx/admin-kit/ui/table";
import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import type { BracketRoundShape } from "@/lib/bracket/round-name";
import type { RoundGroup } from "@/lib/bracket/view";
import { cn } from "@/lib/utils";
import { groupDisplayName } from "@/lib/tournament/group";
import type { Encounter } from "@/types/encounter.types";
import type { FfaLobby } from "@/types/ffa.types";
import type { StageSummary, Standings } from "@/types/tournament.types";

import { MatchCard } from "../../_components/MatchCard";
import {
  currentRoundOf,
  pickRoundWindow,
  splitStandingsByGroup
} from "../tournamentOverview.model";
import type { OverviewMatchPresenter } from "../useOverviewMatchPresenter";
import { OverviewSection, SectionLink } from "./OverviewCards";

/**
 * The mini bracket (§3 ⑥): a window of rounds around the one being played,
 * ending on the stage's decider. The caller decides whether the stage has a
 * bracket to draw at all — a group stage gets `OverviewGroupTable` instead.
 */
export function OverviewMiniBracket({
  stage,
  roundGroups,
  stageEncounters,
  roundShape,
  overviewHref,
  presenter
}: Readonly<{
  stage: StageSummary;
  roundGroups: readonly RoundGroup[];
  stageEncounters: readonly Encounter[];
  roundShape: BracketRoundShape;
  overviewHref: string;
  presenter: OverviewMatchPresenter;
}>) {
  const t = useTranslations();
  const roundLabel = useBracketRoundLabel();

  return (
    <OverviewSection
      title={t("tournamentDetail.overview.bracketMini.title", { stage: stage.name })}
      action={
        <SectionLink href={`${overviewHref}/bracket?stage=${stage.id}`}>
          {t("tournamentDetail.overview.bracketMini.open")}
        </SectionLink>
      }
    >
      <div className="scroll-more flex gap-2 overflow-x-auto pb-1">
        {pickRoundWindow(roundGroups, currentRoundOf(roundGroups)).map((group) => (
          <div className="min-w-[13rem] flex-1 space-y-1.5" key={group.round}>
            <Eyebrow as="div">{roundLabel(group.round, roundShape)}</Eyebrow>
            {group.matches.map((match) => {
              const encounter = stageEncounters.find((item) => item.id === match.id);
              if (!encounter) return null;
              return (
                <MatchCard
                  key={encounter.id}
                  encounter={encounter}
                  eyebrow={presenter.eyebrowOf(encounter)}
                  href={presenter.bracketHref(encounter)}
                  size="sm"
                  streamsCount={presenter.streamsCountOf(encounter)}
                />
              );
            })}
          </div>
        ))}
      </div>
    </OverviewSection>
  );
}

/** The compact ladder: no left gutter, the columns sit flush with the card's padding. */
const LADDER_HEAD = "h-auto px-0 py-1.5 font-medium";
const LADDER_CELL = "px-0 py-1.5";

/** The group stage's ladders, in place of a bracket the stage does not have. */
export function OverviewGroupTable({
  stage,
  stageStandings,
  overviewHref
}: Readonly<{
  stage: StageSummary;
  stageStandings: readonly Standings[];
  overviewHref: string;
}>) {
  const t = useTranslations();

  const standingsGroups = splitStandingsByGroup(stageStandings);
  // One decimal everywhere as soon as any row carries a half point: a
  // right-aligned column of "4" beside "3.5" has no shared decimal to scan.
  const pointsHaveFraction = stageStandings.some((row) => !Number.isInteger(row.points));
  const formatPoints = (points: number) =>
    pointsHaveFraction ? points.toFixed(1) : String(points);

  return (
    <OverviewSection
      title={t("tournamentDetail.overview.groupTable.title", { stage: stage.name })}
      action={
        <SectionLink href={`${overviewHref}/bracket?stage=${stage.id}&view=standings`}>
          {t("tournamentDetail.overview.groupTable.open")}
        </SectionLink>
      }
    >
      {/* Two groups sit side by side rather than stacking: it halves the card
          and pulls the record back next to the name instead of stranding it
          against the far edge of a 900px row. */}
      <div className={cn("grid gap-x-8 gap-y-5", standingsGroups.length > 1 && "sm:grid-cols-2")}>
        {standingsGroups.map((group) => (
          <Table className="caption-top table-fixed text-sm" key={group.key}>
            <caption
              className={cn(
                "text-left",
                group.name === null ? "sr-only" : cn(eyebrowClass(), "pb-1.5")
              )}
            >
              {group.name === null
                ? t("tournamentDetail.overview.groupTable.title", { stage: stage.name })
                : groupDisplayName(group.name, t("common.group"))}
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className={cn(LADDER_HEAD, "w-8 pr-2")}>
                  <span aria-hidden>{t("tournamentDetail.overview.groupTable.pos")}</span>
                  <span className="sr-only">
                    {t("tournamentDetail.overview.groupTable.posLabel")}
                  </span>
                </TableHead>
                <TableHead scope="col" className={cn(LADDER_HEAD, "pr-2")}>
                  {t("tournamentDetail.overview.groupTable.team")}
                </TableHead>
                <TableHead scope="col" className={cn(LADDER_HEAD, "w-20 pr-2 text-right")}>
                  {t("standings.colWDL")}
                </TableHead>
                <TableHead scope="col" className={cn(LADDER_HEAD, "w-12 text-right")}>
                  {t("tournamentDetail.overview.groupTable.points")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {group.rows.map((row) => (
                // A team a Swiss threshold eliminated keeps its place, read as done.
                <TableRow
                  key={row.id}
                  className={cn(row.swiss_status === "eliminated" && "opacity-60")}
                >
                  <TableCell
                    className={cn(LADDER_CELL, "aqt-tnum pr-2 text-[color:var(--aqt-fg-muted)]")}
                  >
                    {row.position}
                  </TableCell>
                  <TableCell className={cn(LADDER_CELL, "pr-2")}>
                    <span className="flex min-w-0 items-center gap-2">
                      <TeamName team={row.team ?? { name: t("common.tbd") }} size="xs" />
                      {row.swiss_status ? (
                        <Badge
                          size="sm"
                          voice="label"
                          tone={row.swiss_status === "qualified" ? "accent" : "neutral"}
                          className="shrink-0"
                        >
                          {t(
                            row.swiss_status === "qualified"
                              ? "standings.swissQualified"
                              : "standings.swissEliminated"
                          )}
                        </Badge>
                      ) : null}
                    </span>
                  </TableCell>
                  {/* W·D·L, not W–L: these stages draw, and a "3–0" printed
                      for a 3W-2D-0L run contradicts both the matches played
                      and the points beside it. */}
                  <TableCell className={cn(LADDER_CELL, "aqt-tnum pr-2 text-right")}>
                    {row.win}·{row.draw}·{row.lose}
                  </TableCell>
                  <TableCell className={cn(LADDER_CELL, "aqt-tnum text-right font-semibold")}>
                    {formatPoints(row.points)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ))}
      </div>
    </OverviewSection>
  );
}

/**
 * An FFA league's lobby tables, in place of a bracket the stage does not have.
 * The same compact ladder as `OverviewGroupTable`, read off the lobby rows the
 * bracket's `FfaStagePanel` draws in full — games played instead of W·D·L,
 * because a lobby has no opponent to beat.
 */
export function OverviewFfaTable({
  stage,
  lobbies,
  overviewHref
}: Readonly<{
  stage: StageSummary;
  lobbies: readonly FfaLobby[];
  overviewHref: string;
}>) {
  const t = useTranslations();

  const seated = lobbies.filter((lobby) => lobby.rows.length > 0);
  const pointsHaveFraction = seated.some((lobby) =>
    lobby.rows.some((row) => !Number.isInteger(row.points))
  );
  const formatPoints = (points: number) =>
    pointsHaveFraction ? points.toFixed(1) : String(points);

  return (
    <OverviewSection
      title={t("tournamentDetail.overview.groupTable.title", { stage: stage.name })}
      action={
        <SectionLink href={`${overviewHref}/bracket?stage=${stage.id}`}>
          {t("tournamentDetail.overview.groupTable.open")}
        </SectionLink>
      }
    >
      <div className={cn("grid gap-x-8 gap-y-5", seated.length > 1 && "sm:grid-cols-2")}>
        {seated.map((lobby) => (
          <Table className="caption-top table-fixed text-sm" key={lobby.encounter_id}>
            <caption
              className={cn(
                "text-left",
                seated.length > 1 ? cn(eyebrowClass(), "pb-1.5") : "sr-only"
              )}
            >
              {lobby.name}
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className={cn(LADDER_HEAD, "w-8 pr-2")}>
                  <span aria-hidden>{t("tournamentDetail.overview.groupTable.pos")}</span>
                  <span className="sr-only">
                    {t("tournamentDetail.overview.groupTable.posLabel")}
                  </span>
                </TableHead>
                <TableHead scope="col" className={cn(LADDER_HEAD, "pr-2")}>
                  {t("tournamentDetail.overview.groupTable.team")}
                </TableHead>
                <TableHead scope="col" className={cn(LADDER_HEAD, "w-16 pr-2 text-right")}>
                  {t("ffa.colGames")}
                </TableHead>
                <TableHead scope="col" className={cn(LADDER_HEAD, "w-12 text-right")}>
                  {t("tournamentDetail.overview.groupTable.points")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {/* Unranked rows (`position` null until the standings job runs)
                  keep their seating order at the bottom — `FfaLobbyTable`'s rule. */}
              {[...lobby.rows]
                .sort(
                  (left, right) =>
                    (left.position ?? Number.MAX_SAFE_INTEGER) -
                      (right.position ?? Number.MAX_SAFE_INTEGER) || left.slot - right.slot
                )
                .map((row) => (
                  <TableRow key={row.team_id}>
                    <TableCell
                      className={cn(LADDER_CELL, "aqt-tnum pr-2 text-[color:var(--aqt-fg-muted)]")}
                    >
                      {row.position ?? "—"}
                    </TableCell>
                    <TableCell className={cn(LADDER_CELL, "pr-2")}>
                      <TeamName
                        team={{ name: row.team_name, image_url: row.team_image_url }}
                        size="xs"
                      />
                    </TableCell>
                    <TableCell className={cn(LADDER_CELL, "aqt-tnum pr-2 text-right")}>
                      {row.games_played}
                    </TableCell>
                    <TableCell className={cn(LADDER_CELL, "aqt-tnum text-right font-semibold")}>
                      {formatPoints(row.points)}
                    </TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        ))}
      </div>
    </OverviewSection>
  );
}
