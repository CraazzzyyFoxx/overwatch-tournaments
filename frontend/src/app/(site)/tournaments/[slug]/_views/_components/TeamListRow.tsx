"use client";

import Link from "next/link";
import { ArrowRight, ChevronDown, Crown } from "lucide-react";
import { useTranslations } from "next-intl";
import type { RoleOntology } from "@/lib/roster/ontology";
import { useFormatter } from "@/lib/datetime/client";

import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import {
  TEAM_CARD_NAME,
  TeamCardDivider,
  TeamPlacement,
  TournamentTeamTable
} from "@/components/TournamentTeamCard";
import { PersonLabel } from "@/components/PlayerName";
import TeamName from "@/components/TeamName";
import { Badge } from "@/components/ui/badge";
import { disclosureChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { sortTeamPlayers } from "@/lib/player";
import { groupDisplayName, groupHue } from "@/lib/tournament/group";
import { cn } from "@/lib/utils";
import type { CatalogEntityChip } from "@/types/catalog.types";
import type { Registration } from "@/types/registration.types";
import type { Team } from "@/types/team.types";
import type { Tournament } from "@/types/tournament.types";

import {
  declaredHeroes,
  MARK_CLASS,
  playerMatches,
  type TeamRecord
} from "../tournamentTeams.model";
import { overviewVariant } from "../tournamentOverview.model";

/**
 * The header row's grid for each set of drawn columns — placement (`p`) and
 * record (`r`) — spelled out whole, because Tailwind only ships classes it
 * can read in the source.
 */
const ROW_COLUMNS = {
  pr: "grid-cols-[2.25rem_minmax(0,1fr)_3rem_1rem] sm:grid-cols-[2.75rem_minmax(0,1fr)_5.5rem_3.5rem_1rem]",
  p: "grid-cols-[2.25rem_minmax(0,1fr)_1rem] sm:grid-cols-[2.75rem_minmax(0,1fr)_5.5rem_1rem]",
  r: "grid-cols-[minmax(0,1fr)_3rem_1rem] sm:grid-cols-[minmax(0,1fr)_5.5rem_3.5rem_1rem]",
  none: "grid-cols-[minmax(0,1fr)_1rem] sm:grid-cols-[minmax(0,1fr)_5.5rem_1rem]"
} as const;
const ROW_CLASS = "grid items-center gap-2.5 px-3.5 sm:gap-4 sm:px-4.5";

/**
 * Which columns the list draws. Ones with nothing to say are left out: before the first match no team has a record or
 * a placement, and an empty gutter plus a dash in every row said nothing a dozen times over.
 */
const columnsOf = (tournament: Tournament, hasPlacement: boolean) => {
  const showsRecord = overviewVariant(tournament) !== "registration";
  return {
    showsRecord,
    grid: ROW_COLUMNS[hasPlacement ? (showsRecord ? "pr" : "p") : showsRecord ? "r" : "none"]
  };
};

/** The list's one head: the columns are named here, not on every team. */
export function TeamListHead({
  tournament,
  hasPlacement,
  hasDraws
}: Readonly<{ tournament: Tournament; hasPlacement: boolean; hasDraws: boolean }>) {
  const t = useTranslations();
  const { showsRecord, grid } = columnsOf(tournament, hasPlacement);
  return (
    <div
      className={cn(
        ROW_CLASS,
        grid,
        "border-b border-[color:var(--aqt-border)] py-2.5 text-caption font-medium text-[color:var(--aqt-fg-dim)]"
      )}
    >
      {hasPlacement ? (
        <span>
          <span aria-hidden>#</span>
          <span className="sr-only">{t("tournamentDetail.overview.groupTable.posLabel")}</span>
        </span>
      ) : null}
      <span>{t("standings.colTeam")}</span>
      <span className="text-right max-sm:hidden">{t("teams.roster.avgSr")}</span>
      {showsRecord ? (
        <span className="text-right">
          {t(hasDraws ? "tournamentDetail.teams.recordWithDraws" : "tournamentDetail.teams.record")}
        </span>
      ) : null}
      <span />
    </div>
  );
}

/**
 * One team as a collapsed team card that unfolds the card's own roster table.
 * `<details>` and not per-row state, so several teams stay open at once and the
 * browser keeps them open across a re-render.
 *
 * `showGroup`: the visible rows span several groups, so the group colour tells
 * them apart; otherwise the chip would repeat one value on every row.
 */
export const TeamListRow = ({
  team,
  tournament,
  hasPlacement,
  hasDraws,
  slug,
  record,
  needle,
  showGroup,
  highlighted,
  registrationsByUser,
  heroesMap,
  ontology
}: {
  team: Team;
  tournament: Tournament;
  /** Some listed team has a place, so the column is drawn. */
  hasPlacement: boolean;
  /** Some team of the tournament drew a series, so every record names its draws. */
  hasDraws: boolean;
  slug: string;
  record: TeamRecord | null | undefined;
  needle: string;
  showGroup: boolean;
  /** The viewer jumped here from "My team". */
  highlighted: boolean;
  registrationsByUser: Map<number, Registration>;
  heroesMap: Map<string, CatalogEntityChip>;
  /** The tournament's own game's scoped ontology; `null` while it loads. */
  ontology: RoleOntology | null;
}) => {
  const t = useTranslations();
  const format = useFormatter();
  const variant = overviewVariant(tournament);
  // A live leader is not on the podium yet: `placement` moves with every result.
  const medal = variant === "completed";
  const { showsRecord, grid } = columnsOf(tournament, hasPlacement);
  const players = sortTeamPlayers(team.players, ontology);
  const roster = team.players.map((player) => ({
    ...player,
    heroes: declaredHeroes(player, registrationsByUser.get(player.user_id), heroesMap)
  }));

  return (
    <details
      id={`team-${team.id}`}
      className={cn(
        "group/disclosure border-b border-[color:var(--aqt-border)] last:border-b-0 open:bg-[color:var(--aqt-overlay-1)]",
        highlighted && "shadow-[inset_3px_0_0_var(--aqt-teal)]"
      )}
    >
      <summary className="cursor-pointer list-none transition-colors hover:bg-[color:var(--aqt-overlay-2)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--aqt-teal)] [&::-webkit-details-marker]:hidden">
        <div className={cn(ROW_CLASS, grid, "py-3")}>
          {hasPlacement ? (
            <span>
              {team.placement == null ? (
                "—"
              ) : (
                <TeamPlacement placement={team.placement} medal={medal} />
              )}
            </span>
          ) : null}
          <span className="flex min-w-0 flex-col gap-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className={TEAM_CARD_NAME}>
                <TeamName team={team} size="sm" />
              </span>
              {showGroup && team.group?.name ? (
                <Badge
                  hue={groupHue(team.group.name)}
                  voice="label"
                  className="hidden shrink-0 sm:inline-flex"
                >
                  {groupDisplayName(team.group.name, t("common.group"))}
                </Badge>
              ) : null}
            </span>
            {/* The roster at a glance: role glyph + nick, captain crowned. A
                  searched battletag shows in full, marked. */}
            <span className="truncate text-caption text-[color:var(--aqt-fg-muted)]">
              {players.map((player) => {
                const matched = needle !== "" && playerMatches(player, needle);
                return (
                  <span
                    key={player.id}
                    className={cn("mr-3 last:mr-0", player.is_substitution && "opacity-60")}
                  >
                    {/* Inline, not flex: an atomic box is clipped whole, so
                          `truncate` could only ellipsize plain text runs. */}
                    <span className="mr-1 inline-block align-[-2px]">
                      <PlayerRoleIcon role={player.role} ontology={ontology} size={13} decorative />
                    </span>
                    {matched ? (
                      <mark className={MARK_CLASS}>
                        <PersonLabel display={player.display} className="inline" />
                      </mark>
                    ) : (
                      <PersonLabel display={player.display} tag="hidden" className="inline" />
                    )}
                    {player.user_id === team.captain_id ? (
                      <Crown
                        aria-hidden
                        className="ml-1 inline-block size-3 align-[-1px] text-[color:var(--aqt-amber)]"
                      />
                    ) : null}
                  </span>
                );
              })}
            </span>
          </span>
          {/* Below `sm` the name needs the width; the expanded roster still
                carries every rank. */}
          <span className="aqt-tnum text-right text-body text-[color:var(--aqt-fg-muted)] max-sm:hidden">
            {format.number(team.avg_sr, { maximumFractionDigits: 0 })}
          </span>
          {showsRecord ? (
            <span className="aqt-tnum text-right text-body font-semibold">
              {!record
                ? "—"
                : hasDraws
                  ? `${record.won}–${record.drawn}–${record.lost}`
                  : `${record.won}–${record.lost}`}
            </span>
          ) : null}
          <ChevronDown className={disclosureChevronClass} aria-hidden />
        </div>
      </summary>
      <TeamCardDivider />
      <TournamentTeamTable
        players={roster}
        tournamentGrid={tournament.division_grid_version}
        discipline={tournament.discipline}
        ontology={ontology}
        captainUserId={team.captain_id}
      />
      <TeamCardDivider />
      <div className="px-3.5 py-1.5 text-label">
        <Link
          href={`/tournaments/${slug}/matches?team=${team.id}`}
          className="inline-flex min-h-6 items-center gap-1 text-[color:var(--aqt-fg-muted)] transition-colors hover:text-[color:var(--aqt-teal)]"
        >
          {t("tournamentDetail.teams.teamMatches")}
          <ArrowRight aria-hidden className="size-3" />
        </Link>
      </div>
    </details>
  );
};
